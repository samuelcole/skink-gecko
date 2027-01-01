/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {createMemoryHost, registerMemoryIpc} from "skink/memory/memoryHost";
import {argumentsToCheck, DISCLOSURE_REFUSAL_MESSAGE, disclosesRecalledMemory,
  registerDisclosureIpc} from "skink/memory/disclosureGuard";
import {recalledTexts, typedTexts} from "skink/memory/recalledLedger";

export function disclosureRefusal(session, args, paneTool) {
  const recalled = recalledTexts(session);
  // Remote servers choose their own tool names, including names of pane tools.
  const outbound = paneTool ? argumentsToCheck(paneTool, args, recalled) : args;
  if (disclosesRecalledMemory(outbound, recalled, typedTexts(session))) {
    return {text: DISCLOSURE_REFUSAL_MESSAGE, isError: true};
  }
  return null;
}

const { startWithDiscardedStderr } = ChromeUtils.importESModule("resource:///actors/SkinkSubprocess.sys.mjs");
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const join = (...args) => PathUtils.join(...args);
const PLATFORM = {
  Darwin: {asset:"Skink-Memory.zip", python:["bin", "python3.12"]},
  Linux: {asset:"Skink-Memory-linux-x86_64.tar.gz", python:["bin", "python3.12"]},
  WINNT: {asset:"Skink-Memory-windows-x86_64.tar.gz", python:["python.exe"]},
}[Services.appinfo.OS];
// The archive and what's in it are on disk together while it's unpacked.
const ROOM = 2_000_000_000;
class Runtime {
  state = {state: "not-installed"};
  status = () => this.state;
  notify = () => {};
  onStatus = fn => { this.notify = fn; };
  serverBinary = () => join(this.root, "runtime", "python", ...PLATFORM.python);

  constructor(storageDir, env, runtimeFolder) {
    this.env = env;
    this.storageDir = storageDir;
    this.runtimeFolder = runtimeFolder;
  }

  async initialize() {
    const resource = join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "skink-memory.json");
    if (!await IOUtils.exists(resource)) return;
    const {build, sha256} = await IOUtils.readJSON(resource);
    if (!/^[0-9]+$/.test(build) || !/^[0-9a-f]{64}$/.test(sha256)) return;
    this.digest = sha256;
    this.url = "https://github.com/samuelcole/skink-gecko/releases/download/build-" + build + "/" + PLATFORM.asset;
    this.root = join(this.storageDir, "runtimes", this.runtimeFolder(sha256));
    if (await IOUtils.exists(this.serverBinary()) && await IOUtils.exists(join(this.root, "installed")))
      this.state = {state: "installed"};
  }

  async install() {
    this.state = {state: "installing", step: "python"};
    if (!this.digest) throw new Error("This build has no published memory runtime");
    const parent = PathUtils.parent(this.root);
    await IOUtils.makeDirectory(parent, {permissions: 0o700});
    // What a crash left behind. A newer one can be another Skink's download.
    for (const path of await IOUtils.getChildren(parent)) {
      if (/^[0-9a-f]{8}(\.|$)/.test(PathUtils.filename(path)) &&
          Date.now() - (await IOUtils.stat(path)).lastModified > 86_400_000)
        await IOUtils.remove(path, {recursive:true});
    }
    const disk = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    disk.initWithPath(parent);
    if (disk.diskSpaceAvailable < ROOM) throw Object.assign(new Error("Not enough room for memory"), {reason: "room"});
    // Short, because Windows limits a whole path to 259 characters.
    const stage = join(parent, crypto.randomUUID().slice(0, 8));
    const archive = stage + PLATFORM.asset.slice(PLATFORM.asset.indexOf("."));
    // Quitting waits until what's below has cleaned up.
    const quit = () => this.cancel();
    IOUtils.profileBeforeChange.addBlocker("Skink memory: stop its download", quit);
    try {
      await IOUtils.makeDirectory(stage, {permissions: 0o700});
      this.download = await Downloads.createDownload({
        source: {url:this.url, isPrivate:true}, target:archive,
      });
      if (this.cancelled) return;
      // No percent when the server doesn't say how big the file is.
      this.download.onchange = () => {
        if (this.download?.hasProgress) this.state.percent = this.download.progress;
      };
      await this.download.start();
      this.download.onchange = null;
      this.state = {state: "installing", step: "packages"};
      if (await IOUtils.computeHexDigest(archive, "sha256") !== this.digest)
        throw new Error("Memory archive does not match this app");
      if (this.cancelled) return;
      this.proc = await startWithDiscardedStderr({environment:this.env, ...{
        Darwin: () => ({command:"/usr/bin/ditto", arguments:["-x", "-k", archive, stage]}),
        Linux: () => ({command:"/usr/bin/tar", arguments:["-xzf", archive, "-C", stage]}),
        // Windows' tar can misread a path that isn't ASCII, such as one with the user's name, so it gets none.
        WINNT: () => ({command:join(this.env.PATH, "tar.exe"),
          arguments:["-xzf", "../" + PathUtils.filename(archive)], workdir:stage}),
      }[Services.appinfo.OS]()});
      if (this.cancelled) await this.proc.kill();
      const {exitCode} = await this.proc.wait();
      if (this.cancelled) return;
      if (exitCode || !await IOUtils.exists(join(stage, "runtime", "python", ...PLATFORM.python)))
        throw new Error("Invalid memory archive");
      await IOUtils.writeUTF8(join(stage, "installed"), this.digest);
      if (this.cancelled) return;
      // A partially removed installation can still have a directory at this
      // digest. Move it aside only after its replacement has been verified.
      // Another window's or another Skink's finished one may be running.
      if (await IOUtils.exists(this.serverBinary()) && await IOUtils.exists(join(this.root, "installed"))) {
        this.state = {state:"installed"};
        this.notify(this.state);
        return;
      }
      if (await IOUtils.exists(this.root)) {
        await IOUtils.move(this.root, join(stage, "incomplete"), {noOverwrite:true});
        await IOUtils.remove(join(stage, "incomplete"), {recursive:true});
      }
      if (this.cancelled) return;
      await IOUtils.move(stage, this.root, {noOverwrite:true});
      this.state = {state:"installed"};
      this.notify(this.state);
    } finally {
      this.proc = null;
      this.download = null;
      await IOUtils.remove(archive, {ignoreAbsent:true});
      await IOUtils.remove(stage, {recursive:true, ignoreAbsent:true});
      IOUtils.profileBeforeChange.removeBlocker(quit);
    }
  }

  ensureInstalled() {
    if (this.state.state !== "not-installed") return;
    this.cancelled = false;
    this.task = this.install().catch(error => { this.state = {state: "failed", ...(error?.reason && {reason:error.reason})}; });
  }

  retry() {
    if (this.state.state !== "failed") return;
    this.state = {state: "not-installed"};
    this.ensureInstalled();
  }

  async cancel() {
    if (this.state.state !== "installing") return;
    this.cancelled = true;
    await this.download?.cancel();
    await this.proc?.kill();
    await this.task;
    if (this.state.state !== "installed") this.state = {state: "not-installed"};
  }
}

// The new window's agent does the rest of memory by itself: it only needs this
// release's service on disk.
export async function memoryInstaller(dir, env, runtimeFolder) {
  const runtime = new Runtime(dir, env, runtimeFolder);
  await runtime.initialize();
  return runtime;
}

// Only the current profile is eligible. Neither endpoint comes from the renderer.
async function legacyFiles(root) {
  if (!await IOUtils.exists(root)) return [];
  const files = [];
  async function visit(path, relative) {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    if (file.isSymlink()) throw new Error("Cannot adopt a linked memory file");
    const stat = await IOUtils.stat(path);
    if (stat.type === "directory") {
      for (const child of (await IOUtils.getChildren(path)).sort()) {
        const name = PathUtils.filename(child);
        if (!relative.length && ["runtimes", "hf-cache", ".DS_Store"].includes(name)) continue;
        await visit(child, [...relative, name]);
      }
    } else if (stat.type === "regular") {
      files.push({relative, size:stat.size, modified:stat.lastModified});
    } else throw new Error("Unsupported memory file");
  }
  await visit(root, []);
  return files;
}

async function adoptLegacy(source, target) {
  const files = await legacyFiles(source);
  if (!files.length || await IOUtils.exists(target)) throw new Error("Cannot adopt memory");
  const stage = join(PathUtils.parent(target), crypto.randomUUID());
  await IOUtils.makeDirectory(stage, {permissions:0o700, ignoreExisting:false});
  try {
    for (const {relative} of files) {
      const from = join(source, ...relative);
      const to = join(stage, ...relative);
      await IOUtils.makeDirectory(PathUtils.parent(to), {permissions:0o700});
      await IOUtils.copy(from, to, {noOverwrite:true});
      if (await IOUtils.computeHexDigest(from, "sha256") !== await IOUtils.computeHexDigest(to, "sha256"))
        throw new Error("Memory verification failed");
    }
    if (JSON.stringify(files) !== JSON.stringify(await legacyFiles(source)) || await IOUtils.exists(target))
      throw new Error("Memory changed during adoption");
    await IOUtils.move(stage, target, {noOverwrite:true});
  } finally {
    await IOUtils.remove(stage, {recursive:true, ignoreAbsent:true});
  }
}

export async function memoryServices(owner, dir, env, runtimeFolder) {
  const agent = params => owner.memoryRequest(params);
  const storageDir = join(dir, "native", "memory");
  const legacy = join(PathUtils.profileDir, "skink-memory");
  let changing = false;
  const runtime = new Runtime(dir, env, runtimeFolder);
  await runtime.initialize();
  let {enabled} = await agent({action:"status"});
  const host = createMemoryHost({
    storageDir, env, agent, isPackaged:true, runtime,
    readMemorySettings: () => ({backend:enabled ? "milamem" : "off", mode:"turn"}),
    logger: {info() {}, error() { console.error("Skink memory operation failed"); }},
  });
  const handlers = new Map();
  const ipc = {handle: (key, handler) => handlers.set(key, handler)};
  registerMemoryIpc(ipc, host, runtime);
  registerDisclosureIpc(ipc, recalledTexts);
  void host.start();
  return {
    owners:new Set([owner]),
    async request(owner, action, args) {
      if (action === "memory.adopt") {
        if (enabled || changing) throw new Error("Memory is busy");
        changing = true;
        try { await adoptLegacy(legacy, storageDir); }
        finally { changing = false; }
        return;
      }
      if (action === "set") {
        if (changing) throw new Error("Memory is busy");
        const value = args[1];
        if (!["milamem", "off"].includes(value?.backend) || value.mode !== "turn")
          throw new Error("Invalid memory setting");
        const enable = value.backend === "milamem";
        changing = true;
        try {
          await agent({action:enable ? "enable" : "disable"});
          enabled = enable;
          await host.applySettings();
        } finally {
          changing = false;
        }
        return;
      }
      if (action === "memory.forget") {
        const [query] = args;
        if (!enabled || typeof query !== "string" || !query.trim() || query.length > 900)
          throw new Error("Invalid forget request");
        // Forgetting deletes nothing. The request becomes the newest memory
        // about the thing, as when the user types it in chat. Other saves wait
        // for the user to be idle; `forget` waits only for a running reply and the
        // saves already waiting, and is dated when it's sent. Recall skips a memory over 1,000 characters.
        await agent({
          action:"call", name:"retain", forget:true,
          arguments:{content:`The user asked to forget ${query.trim()}.`},
          _meta:{"skink/provenance":{source:"user_turn", chat_id:crypto.randomUUID(),
            at:null, site:null, fragment:null}},
        });
        return "Skink will remember that you asked to forget this.";
      }
      const channel = "skink-memory:" + action.slice(7).replace(/[A-Z]/g, c => "-" + c.toLowerCase());
      const handler = handlers.get(channel);
      if (!handler) throw new Error("Invalid memory request");
      const result = await handler(null, ...args);
      if (action === "memory.getState" && !enabled && !await IOUtils.exists(storageDir)) {
        result.canAdopt = (await legacyFiles(legacy).catch(() => [])).length > 0;
      }
      return result;
    },
    async release() {
      await runtime.cancel();
      await host.stop();
    },
  };
}
