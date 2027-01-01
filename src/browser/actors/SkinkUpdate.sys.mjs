/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's updater, for macOS and Windows. Once a day it looks for a newer
// published build, then downloads and verifies it. On a Mac it replaces the app
// after it quits. On Windows it runs the new build's own installer, and only
// when asked to: see WindowsUpdater.
//
// The release feed and the download are only pointers. What an update must be
// is decided by the download itself. On a Mac: intact, signed by the running
// app's own Developer ID team, notarized, and carrying (inside its signature)
// the build number that was offered, higher than the running one. An app with
// no signing team, such as a development build, never updates.

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";
import { NetUtil } from "resource://gre/modules/NetUtil.sys.mjs";
import { Downloads } from "resource://gre/modules/Downloads.sys.mjs";
import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const BUNDLE_ID = "io.github.samuelcole.skink-gecko";
const DAY = 24 * 60 * 60;
export const CHANGED = "skink-update-changed";

// Runs after the app quits, so it can't live in the bundle it replaces.
// Arguments: the app's pid, the app, the staged app, the code requirement,
// what to open the app with afterwards, a log file, and how many half
// seconds to wait for the app to exit.
export const INSTALL_SCRIPT = `
pid=$1 app=$2 staged=$3 requirement=$4 relaunch=$5 log=$6 tries=$7
PATH=/usr/bin:/bin:/usr/sbin:/sbin
# Logging out quits the app and then signals what's left: finish anyway.
trap '' HUP INT TERM
exec > "$log" 2>&1
new="$app/.skink-update.app"

running() {
  kill -0 "$pid" 2>/dev/null || ps -Axo comm= | grep -qF "$app/Contents/MacOS/"
}

# Exchange two folders in one step (RENAME_SWAP, APFS only), so there is
# never a moment without a whole app. No shell command can, but osascript can call it.
swap() {
  /usr/bin/osascript -l JavaScript -e '
    ObjC.import("stdlib");
    ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]]);
    function run(paths) { if ($.renamex_np(paths[0], paths[1], 2) !== 0) $.exit(1); }
  ' "$1" "$2"
}

install() {
  rm -rf "$new"
  # The slow copy happens inside the app's folder, because a swap needs both on one volume.
  ditto "$staged" "$new" || return 1
  codesign --verify --deep --strict -R "$requirement" "$new" || return 1
  xattr -dr com.apple.quarantine "$new"
  if running; then echo "the app is running again"; return 1; fi
  # Ask for the new files to be written out before anything points at them.
  sync
  swap "$new/Contents" "$app/Contents"
}

while running; do
  tries=$((tries - 1))
  if [ "$tries" -le 0 ]; then echo "the app is still running"; exit 1; fi
  sleep 0.5
done
install
result=$?
echo "install result: $result"
rm -rf "$new"
touch "$app"
"$relaunch" "$app"
exit "$result"
`;

function nsFile(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file;
}

async function run(command, ...args) {
  const proc = await Subprocess.call({
    command,
    arguments: args,
    environment: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    stderr: "stdout",
  });
  let output = "";
  for (let text; (text = await proc.stdout.readString()); ) {
    output += text;
  }
  const { exitCode } = await proc.wait();
  return { ok: exitCode === 0, output: output.trim() };
}

function parseBuild(text) {
  return /^[1-9][0-9]{0,8}$/.test(text) ? Number(text) : 0;
}

// Release builds record their number beside the memory archive's digest
// (scripts/memory-archive.sh), before signing. Other builds have no number.
async function buildOf(resources) {
  const path = PathUtils.join(resources, "skink-memory.json");
  if (!(await IOUtils.exists(path))) {
    return 0;
  }
  return parseBuild((await IOUtils.readJSON(path)).build);
}

/** What macOS must say about an update's signature, or null if `app` has no team to match. */
export async function requirementFor(app) {
  const { ok, output } = await run("/usr/bin/codesign", "-dv", app);
  const team = ok && /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(output)?.[1];
  return team
    ? `=anchor apple generic and identifier "${BUNDLE_ID}" and certificate leaf[subject.OU] = "${team}"`
    : null;
}

async function fetchReleases() {
  // AbortSignal.timeout() needs a window, which a system module doesn't have.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(Services.prefs.getStringPref("skink.update.feed"), {
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The release list answered ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function newestRelease(releases, wanted) {
  let newest = null;
  for (const { tag_name, draft, assets } of releases) {
    const build = parseBuild(/^build-(.*)$/.exec(tag_name)?.[1]);
    const asset = assets.find(({ name }) => wanted.test(name));
    if (build && !draft && asset && build > (newest?.build ?? 0)) {
      newest = { build, url: asset.browser_download_url, digest: asset.digest };
    }
  }
  return newest;
}

export class Updater {
  status = { state: "idle" };
  /** The release's file for this system. */
  asset = /^Skink-Gecko\.zip$/;
  /** What reopens the app after "Restart to update". A test can put a stand-in here. */
  opener = "/usr/bin/open";
  #relaunch = false;
  #checking = null;
  #interval = null;
  #timers;

  constructor(app) {
    this.app = app;
    this.folder = PathUtils.join(PathUtils.localProfileDir, "skink-updates");
  }

  /**
   * `state` is "idle", "ready" or "unwritable". On a Mac a ready update also
   * installs on quit. On Windows there is also "starting", while the installer
   * starts and asks for permission, and `failed` on a ready update that didn't.
   */
  set(status) {
    this.status = status;
    Services.obs.notifyObservers(null, CHANGED);
  }

  get enabled() {
    return Services.prefs.getBoolPref("skink.update.enabled", false);
  }

  /** Where an update that passed every check waits. */
  staged(build) {
    return PathUtils.join(this.folder, `build-${build}`, "Skink Gecko.app");
  }

  /** Learn what this app is. False if it can't tell whose updates to accept. */
  async identify() {
    this.build ??= await buildOf(PathUtils.join(this.app, "Contents", "Resources"));
    this.requirement ??= this.build ? await requirementFor(this.app) : null;
    return !!this.requirement;
  }

  async start(timers = Cc["@mozilla.org/updates/timer-manager;1"].getService(Ci.nsIUpdateTimerManager)) {
    if (!(await this.identify())) {
      return;
    }
    await this.prepare();
    if (!(await this.unfinished())) {
      await this.#restore();
    }
    this.#timers = timers;
    this.#schedule(DAY);
  }

  async prepare() {
    this.watchQuit();
    // Left behind if an install was cut short.
    await IOUtils.remove(PathUtils.join(this.app, ".skink-update.app"), { recursive: true, ignoreAbsent: true });
  }

  /** Whether an update was cut short and will start again by itself. */
  async unfinished() {
    return false;
  }

  #schedule(seconds) {
    // A one-off check without start() must not start a timer.
    if (!this.#timers || this.#interval === seconds) {
      return;
    }
    // The manager ignores a second registration. Reuse the same ID so it
    // measures the new interval from the check that just ran.
    if (this.#interval !== null) {
      this.#timers.unregisterTimer("skink-update");
    }
    this.#timers.registerTimer("skink-update", () => this.check().catch(console.error), seconds);
    this.#interval = seconds;
  }

  // An update staged earlier may not have been installed: the app crashed, or
  // the installer gave up. Keep it if it's still good, and clear out the rest.
  async #restore() {
    for (const path of await IOUtils.getChildren(this.folder, { ignoreAbsent: true })) {
      const build = parseBuild(/^build-(.*)$/.exec(PathUtils.filename(path))?.[1]);
      try {
        if (build <= Math.max(this.build, this.status.build ?? 0)) {
          throw new Error("not newer");
        }
        await this.verify(this.staged(build), build);
        this.set({ state: "ready", build });
      } catch {
        await IOUtils.remove(path, { recursive: true });
      }
    }
  }

  async verify(app, offered) {
    const signature = await run(
      "/usr/bin/codesign", "--verify", "--deep", "--strict", "-R", this.requirement, app
    );
    if (!signature.ok) {
      throw new Error(`Refused an update: its signature isn't Skink's or it was changed (${signature.output})`);
    }
    const gatekeeper = await run("/usr/sbin/spctl", "--assess", "--type", "execute", app);
    if (!gatekeeper.ok) {
      throw new Error(`Refused an update: macOS doesn't accept it (${gatekeeper.output})`);
    }
    // Read only now, when the signature covers it.
    this.checkBuild(await buildOf(PathUtils.join(app, "Contents", "Resources")), offered);
  }

  checkBuild(build, offered) {
    if (build !== offered || build <= this.build) {
      throw new Error(`Refused an update: it is build ${build}, offered as ${offered} to build ${this.build}`);
    }
  }

  check() {
    this.#checking ??= this.#check().finally(() => {
      this.#checking = null;
    });
    return this.#checking;
  }

  async #check() {
    if (!this.enabled || !(await this.identify())) {
      return;
    }
    // Only retry a failed release list, never a failed download or install.
    let release;
    try {
      const releases = await fetchReleases();
      if (!Array.isArray(releases)) {
        throw new Error("Expected a release list");
      }
      release = newestRelease(releases, this.asset);
    } catch (error) {
      this.#schedule(60 * 60);
      throw error;
    }
    this.#schedule(DAY);
    const current = this.status.state === "ready" ? this.status.build : this.build;
    if (!release || release.build <= current) {
      return;
    }
    if (!this.writable) {
      this.set({ state: "unwritable", build: release.build });
      return;
    }
    await this.#stage(release);
    this.set({ state: "ready", build: release.build });
  }

  // Also false for an app opened straight from Downloads, which macOS runs from a read-only copy.
  get writable() {
    return [this.app, PathUtils.join(this.app, "Contents")].every(path => nsFile(path).isWritable());
  }

  async #stage(release) {
    const part = PathUtils.join(this.folder, "part");
    await IOUtils.remove(part, { recursive: true, ignoreAbsent: true });
    await IOUtils.makeDirectory(part, { permissions: 0o700 });
    try {
      await this.download(release, part);
      await IOUtils.move(part, PathUtils.join(this.folder, `build-${release.build}`));
    } finally {
      await IOUtils.remove(part, { recursive: true, ignoreAbsent: true });
    }
  }

  /** Put the update in `folder` and verify it, or throw. */
  async download({ build, url }, folder) {
    const archive = PathUtils.join(folder, "Skink-Gecko.zip");
    const download = await Downloads.createDownload({
      source: {
        url,
        isPrivate: true,
        adjustChannel(channel) {
          channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
        },
      },
      target: archive,
    });
    await download.start();
    const unpacked = await run("/usr/bin/ditto", "-x", "-k", archive, folder);
    if (!unpacked.ok) {
      throw new Error(`Couldn't unpack an update (${unpacked.output})`);
    }
    await this.verify(PathUtils.join(folder, "Skink Gecko.app"), build);
    await IOUtils.remove(archive);
  }

  watchQuit() {
    Services.obs.addObserver(this, "quit-application");
  }

  observe() {
    Services.obs.removeObserver(this, "quit-application");
    if (this.status.state !== "ready" || !this.enabled) {
      return;
    }
    const args = [
      "-c", INSTALL_SCRIPT, "skink-update",
      String(Services.appinfo.processID),
      this.app,
      this.staged(this.status.build),
      this.requirement,
      this.#relaunch ? this.opener : "/usr/bin/true",
      PathUtils.join(this.folder, "install.log"),
      "120",
    ];
    // Subprocess kills its children when the app shuts down; nsIProcess leaves them running.
    const process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
    process.init(nsFile("/bin/sh"));
    process.runw(false, args, args.length);
  }

  /** Quit, install the update and open the app again. */
  restart() {
    const cancel = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
    Services.obs.notifyObservers(cancel, "quit-application-requested");
    if (cancel.data) {
      return;
    }
    // Not eRestart: that would start the old app again before it could be replaced.
    this.#relaunch = true;
    Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
    // Not shuttingDown: that's still false here, while the windows close.
    if (!Services.startup.attemptingQuit) {
      this.#relaunch = false;
    }
  }
}

// Windows. Microsoft signs Skink with a new certificate every few days, and puts
// the same number in each for the same verified publisher: an extended key usage
// below this one. Everything under ".1." there is about the service, not who signed.
const PUBLISHER = /^1\.3\.6\.1\.4\.1\.311\.97\.(?!1\.)\d+(\.\d+)*$/;

// The parts of a DER value, one after another.
function der(bytes, start = 0, end = bytes.length) {
  const parts = [];
  while (start < end) {
    const tag = bytes[start];
    let length = bytes[start + 1];
    let at = start + 2;
    if (length & 0x80) {
      const size = length & 0x7f;
      length = 0;
      for (let i = 0; i < size; i++) {
        length = length * 256 + bytes[at++];
      }
    }
    start = at + length;
    if (!(start <= end)) {
      throw new Error("Not a certificate");
    }
    parts.push({ tag, at, end: start });
  }
  return parts;
}

function objectId(bytes, { at, end }) {
  const numbers = [];
  let number = 0;
  for (const byte of bytes.slice(at, end)) {
    number = number * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      numbers.push(number);
      number = 0;
    }
  }
  const first = Math.min(Math.floor(numbers[0] / 40), 2);
  return [first, numbers[0] - first * 40, ...numbers.slice(1)].join(".");
}

/** Who a signing certificate (DER bytes) was issued to, or null if it isn't one of Microsoft's for a publisher. */
export function publisherOf(certificate) {
  const inside = part => der(certificate, part.at, part.end);
  const [signed] = inside(der(certificate)[0]);
  const extensions = inside(signed).find(part => part.tag === 0xa3);
  for (const extension of extensions ? inside(inside(extensions)[0]) : []) {
    const parts = inside(extension);
    if (objectId(certificate, parts[0]) === "2.5.29.37") {
      const uses = inside(inside(parts.at(-1))[0]).map(use => objectId(certificate, use));
      const publishers = uses.filter(use => PUBLISHER.test(use));
      return publishers.length === 1 ? publishers[0] : null;
    }
  }
  return null;
}

// Save an address to a file. Firefox works out its digest, and on Windows who
// signed it: nobody, unless Windows trusts the signature and the file is unchanged.
function save(url, path) {
  const saver = Cc["@mozilla.org/network/background-file-saver;1?mode=streamlistener"]
    .createInstance(Ci.nsIBackgroundFileSaver);
  const listener = saver.QueryInterface(Ci.nsIStreamListener);
  const channel = NetUtil.newChannel({ uri: url, loadUsingSystemPrincipal: true });
  channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS | Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING;
  return new Promise((resolve, reject) => {
    saver.enableSha256();
    saver.enableSignatureInfo();
    saver.observer = {
      onTargetChange() {},
      onSaveComplete(_saver, status) {
        if (!Components.isSuccessCode(status)) {
          reject(new Error(`Couldn't save an update (${status})`));
          return;
        }
        const sha256 = Array.from(saver.sha256Hash, c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
        // The first signer's chain: its own certificate first, and last the root Windows trusts.
        const chain = saver.signatureInfo[0] ?? [];
        resolve({
          sha256,
          publisher: chain.length ? publisherOf(chain[0]) : null,
          root: String(chain.at(-1)),
        });
      },
    };
    saver.setTarget(nsFile(path), false);
    channel.asyncOpen({
      onStartRequest: request => listener.onStartRequest(request),
      onDataAvailable: (...args) => listener.onDataAvailable(...args),
      onStopRequest(request, status) {
        listener.onStopRequest(request, status);
        const answered = !(request instanceof Ci.nsIHttpChannel) || (Components.isSuccessCode(status) && request.requestSucceeded);
        saver.finish(answered ? status : Cr.NS_ERROR_FAILURE);
      },
    });
  });
}

/**
 * Windows. An update is the new build's signed installer, which has an update
 * mode (skink-update.nsh). It must be signed by the publisher of the running
 * app, under the same root (only Microsoft's own numbers mean anything), and carry the offered build number in its signed version details.
 *
 * Skink starts it while still open, because Windows may ask the person for
 * permission, and a no must change nothing. Skink quits once the installer
 * says it may go on.
 */
export class WindowsUpdater extends Updater {
  asset = /^skink-[\d.]+\+\d+-setup\.exe$/;
  writable = true; // Windows asks for permission if it needs it.

  staged(build) {
    return PathUtils.join(this.folder, `build-${build}`, "skink-setup.exe");
  }

  async identify() {
    this.build ??= await buildOf(this.app);
    if (this.build && !this.publisher) {
      const copy = PathUtils.join(this.folder, "running.exe");
      await IOUtils.makeDirectory(this.folder);
      try {
        ({ publisher: this.publisher, root: this.root } = await this.copy(PathUtils.join(this.app, "skink.exe"), copy));
      } finally {
        await IOUtils.remove(copy, { ignoreAbsent: true });
      }
    }
    return !!this.publisher;
  }

  /** Copy a file. Resolves to the copy's digest and publisher. */
  copy(from, to) {
    return save(Services.io.newFileURI(nsFile(from)).spec, to);
  }

  /** The build number in an installer's version details. */
  buildIn(installer) {
    try {
      const version = nsFile(installer).QueryInterface(Ci.nsILocalFileWin).getVersionInfoField("ProductVersion");
      return parseBuild(/\+(\d+)$/.exec(version)?.[1]);
    } catch {
      return 0; // It has none.
    }
  }

  async prepare() {}

  // The next sign-in runs the downloaded installer again, so it has to stay.
  unfinished() {
    return IOUtils.exists(`${this.app}.before-update\\skink.exe`);
  }

  // What's checked is a fresh copy, which then takes the file's place.
  async verify(installer, offered, digest) {
    const copy = `${installer}.checked.exe`;
    try {
      const { sha256, publisher, root } = await this.copy(installer, copy);
      if (digest && digest !== `sha256:${sha256}`) {
        throw new Error("Refused an update: it isn't the file that was published");
      }
      if (!publisher || publisher !== this.publisher || root !== this.root) {
        throw new Error("Refused an update: its signature isn't Skink's or it was changed");
      }
      this.checkBuild(this.buildIn(copy), offered);
      await IOUtils.move(copy, installer);
    } finally {
      await IOUtils.remove(copy, { ignoreAbsent: true });
    }
  }

  async download({ build, url, digest }, folder) {
    const installer = PathUtils.join(folder, "skink-setup.exe");
    await save(url, installer);
    await this.verify(installer, build, digest);
  }

  async restart() {
    const { state, build } = this.status;
    if (state !== "ready") {
      return;
    }
    const cancel = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
    Services.obs.notifyObservers(cancel, "quit-application-requested");
    if (cancel.data) {
      return;
    }
    this.set({ state: "starting", build });
    const installer = this.staged(build);
    try {
      await this.verify(installer, build);
    } catch (error) {
      console.error(error);
      // It changed since it was downloaded. The next check gets it again.
      await IOUtils.remove(PathUtils.parent(installer), { recursive: true, ignoreAbsent: true });
      this.set({ state: "idle" });
      return;
    }
    const run = this.#run(installer);
    if (await run.allowed) {
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
      // If a window stayed open, the installer gives up after two minutes,
      // having changed nothing. Until then, closing Skink still updates it.
      await run.ended;
    }
    this.set({ state: "ready", build, failed: true });
  }

  // Start the installer. `allowed` resolves to true once it has permission and
  // waits for Skink to close, or false if it ends before that.
  #run(installer) {
    const pid = Services.appinfo.processID;
    const ready = `${this.app}.ready-${pid}`;
    const process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
    process.init(nsFile(installer));
    const args = [`/SkinkUpdate=${pid}`, `/InstallDirectoryPath=${this.app}`, `/SkinkInstaller=${installer}`];
    let running = true;
    const ended = new Promise(resolve => {
      const end = () => {
        running = false;
        resolve();
      };
      try {
        process.runwAsync(args, args.length, end);
      } catch (error) {
        console.error(error);
        end();
      }
    });
    const waitForReady = async () => {
      while (running) {
        if (await IOUtils.exists(ready)) {
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      return false;
    };
    return { allowed: waitForReady(), ended };
  }
}

function ownUpdater() {
  const program = Services.dirsvc.get("XREExeF", Ci.nsIFile);
  switch (Services.appinfo.OS) {
    case "Darwin":
      return new Updater(program.parent.parent.parent.path); // Contents/MacOS/skink, three levels down.
    case "WINNT":
      return new WindowsUpdater(program.parent.path);
  }
  return null;
}

/** This app's own updater, or null on a system without one. */
export const SkinkUpdate = ownUpdater();

let started = false;
/** Each Skink window calls this; the first call starts the daily check. */
export function startUpdates() {
  if (started || !SkinkUpdate) {
    return;
  }
  started = true;
  SkinkUpdate.start().catch(console.error);
}
