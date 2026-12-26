/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's updater, macOS only. Once a day it looks for a newer published
// build, downloads and verifies it, and replaces the app after it quits.
//
// The release feed and the download are only pointers. What an update must be
// is decided by the downloaded bundle itself: intact, signed by the running
// app's own Developer ID team, notarized, and carrying (inside its signature)
// the build number that was offered, higher than the running one. An app with
// no signing team, such as a development build, never updates.

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";
import { Downloads } from "resource://gre/modules/Downloads.sys.mjs";
import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const BUNDLE_ID = "io.github.samuelcole.skink-gecko";
const ASSET = "Skink-Gecko.zip";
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
async function buildOf(app) {
  const path = PathUtils.join(app, "Contents", "Resources", "skink-memory.json");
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

function newestRelease(releases) {
  let newest = null;
  for (const { tag_name, draft, assets } of releases) {
    const build = parseBuild(/^build-(.*)$/.exec(tag_name)?.[1]);
    const url = assets.find(asset => asset.name === ASSET)?.browser_download_url;
    if (build && !draft && url && build > (newest?.build ?? 0)) {
      newest = { build, url };
    }
  }
  return newest;
}

export class Updater {
  status = { state: "idle" };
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

  /** `state` is "idle", "ready" (installs on quit) or "unwritable". */
  set(status) {
    this.status = status;
    Services.obs.notifyObservers(null, CHANGED);
  }

  get enabled() {
    return Services.prefs.getBoolPref("skink.update.enabled", false);
  }

  #staged(build) {
    return PathUtils.join(this.folder, `build-${build}`, "Skink Gecko.app");
  }

  async #identify() {
    this.build ??= await buildOf(this.app);
    this.requirement ??= this.build ? await requirementFor(this.app) : null;
    return !!this.requirement;
  }

  async start(timers = Cc["@mozilla.org/updates/timer-manager;1"].getService(Ci.nsIUpdateTimerManager)) {
    if (!(await this.#identify())) {
      return;
    }
    this.watchQuit();
    // Left behind if an install was cut short.
    await IOUtils.remove(PathUtils.join(this.app, ".skink-update.app"), { recursive: true, ignoreAbsent: true });
    await this.#restore();
    this.#timers = timers;
    this.#schedule(DAY);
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
        await this.#verify(this.#staged(build), build);
        this.set({ state: "ready", build });
      } catch {
        await IOUtils.remove(path, { recursive: true });
      }
    }
  }

  async #verify(app, offered) {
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
    const build = await buildOf(app);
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
    if (!this.enabled || !(await this.#identify())) {
      return;
    }
    // Only retry a failed release list, never a failed download or install.
    let release;
    try {
      const releases = await fetchReleases();
      if (!Array.isArray(releases)) {
        throw new Error("Expected a release list");
      }
      release = newestRelease(releases);
    } catch (error) {
      this.#schedule(60 * 60);
      throw error;
    }
    this.#schedule(DAY);
    const current = this.status.state === "ready" ? this.status.build : this.build;
    if (!release || release.build <= current) {
      return;
    }
    // Also true of an app opened straight from Downloads, which macOS runs from a read-only copy.
    if (![this.app, PathUtils.join(this.app, "Contents")].every(path => nsFile(path).isWritable())) {
      this.set({ state: "unwritable", build: release.build });
      return;
    }
    await this.#stage(release);
    this.set({ state: "ready", build: release.build });
  }

  async #stage({ build, url }) {
    const part = PathUtils.join(this.folder, "part");
    const archive = PathUtils.join(part, ASSET);
    await IOUtils.remove(part, { recursive: true, ignoreAbsent: true });
    await IOUtils.makeDirectory(part, { permissions: 0o700 });
    try {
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
      const unpacked = await run("/usr/bin/ditto", "-x", "-k", archive, part);
      if (!unpacked.ok) {
        throw new Error(`Couldn't unpack an update (${unpacked.output})`);
      }
      await this.#verify(PathUtils.join(part, "Skink Gecko.app"), build);
      await IOUtils.remove(archive);
      await IOUtils.move(part, PathUtils.join(this.folder, `build-${build}`));
    } finally {
      await IOUtils.remove(part, { recursive: true, ignoreAbsent: true });
    }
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
      this.#staged(this.status.build),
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

// Contents/MacOS/skink, three levels down.
const ownApp = () => Services.dirsvc.get("XREExeF", Ci.nsIFile).parent.parent.parent.path;

export const SkinkUpdate = new Updater(
  Services.appinfo.OS === "Darwin" ? ownApp() : null
);

let started = false;
/** Each Skink window calls this; the first call starts the daily check. */
export function startUpdates() {
  if (started || Services.appinfo.OS !== "Darwin") {
    return;
  }
  started = true;
  SkinkUpdate.start().catch(console.error);
}
