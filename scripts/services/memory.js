/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {createMemoryHost, registerMemoryIpc, withPackagedDefault} from "skink/memory/memoryHost";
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

const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const join = (...args) => PathUtils.join(...args);
const PREF = "skink.ui.skinkMemory";
const settings = () => withPackagedDefault(JSON.parse(Services.prefs.getStringPref(PREF, "null")), true);

class Runtime {
  state = {state: "not-installed"};
  status = () => this.state;
  onStatus = fn => { this.notify = fn; };
  serverBinary = () => join(this.root, "runtime", "python", "bin", "python3.12");

  constructor(storageDir, env) {
    this.env = env;
    this.storageDir = storageDir;
  }

  async initialize() {
    const resource = join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "skink-memory.json");
    if (!await IOUtils.exists(resource)) return;
    const {build, sha256} = await IOUtils.readJSON(resource);
    if (!/^[0-9]+$/.test(build) || !/^[0-9a-f]{64}$/.test(sha256)) return;
    this.digest = sha256;
    this.url = "https://github.com/samuelcole/skink-gecko/releases/download/build-" + build + "/Skink-Memory.zip";
    this.root = join(this.storageDir, "runtimes", sha256);
    if (await IOUtils.exists(this.serverBinary()) && await IOUtils.exists(join(this.root, "installed")))
      this.state = {state: "installed"};
  }

  async install() {
    this.state = {state: "installing", step: "python"};
    if (!this.digest) throw new Error("This build has no published memory runtime");
    const parent = PathUtils.parent(this.root);
    await IOUtils.makeDirectory(parent, {permissions: 0o700});
    const stage = join(parent, crypto.randomUUID());
    const archive = stage + ".zip";
    await IOUtils.makeDirectory(stage, {permissions: 0o700});
    try {
      this.download = await Downloads.createDownload({
        source: {url:this.url, isPrivate:true}, target:archive,
      });
      if (this.cancelled) return;
      await this.download.start();
      this.state.step = "packages";
      if (await IOUtils.computeHexDigest(archive, "sha256") !== this.digest)
        throw new Error("Memory archive does not match this app");
      if (this.cancelled) return;
      this.proc = await Subprocess.call({
        command:"/usr/bin/ditto", arguments:["-x", "-k", archive, stage], environment:this.env,
      });
      if (this.cancelled) await this.proc.kill();
      const {exitCode} = await this.proc.wait();
      if (this.cancelled) return;
      if (exitCode || !await IOUtils.exists(join(stage, "runtime", "python", "bin", "python3.12")))
        throw new Error("Invalid memory archive");
      await IOUtils.writeUTF8(join(stage, "installed"), this.digest);
      if (this.cancelled) return;
      // A partially removed installation can still have a directory at this
      // digest. Move it aside only after its replacement has been verified.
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
    }
  }

  ensureInstalled() {
    if (this.state.state !== "not-installed") return;
    this.cancelled = false;
    this.task = this.install().catch(() => { this.state = {state: "failed"}; });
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
    this.state = {state: "not-installed"};
  }
}

let shared;
let shutdown = Promise.resolve();
export function memoryServices(owner) {
  shared ??= shutdown.then(createServices);
  return shared.then(service => {
    service.owners.add(owner);
    return service;
  });
}

async function createServices() {
  const storageDir = join(PathUtils.profileDir, "skink-memory");
  const env = {HOME: PathUtils.profileDir, PATH: "/usr/bin:/bin"};
  const runtime = new Runtime(storageDir, env);
  await runtime.initialize();
  const owners = new Set();
  const pending = new Map();
  const host = createMemoryHost({
    storageDir, env, isPackaged: true, runtime, readMemorySettings: settings,
    logger: {info() {}, error() { console.error("Skink memory operation failed"); }},
    complete(request) {
      const owner = [...owners].at(-1);
      const id = Services.uuid.generateUUID().toString();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(null), 75000);
        function finish(text) {
          clearTimeout(timer);
          pending.delete(id);
          if (typeof text === "string") resolve(text);
          else reject(new Error("Model unavailable"));
        }
        pending.set(id, {owner, finish});
        owner.sendAsyncMessage("Event", {pane:"memory.model", args:[id, request]});
      });
    },
  });
  const handlers = new Map();
  const ipc = {handle: (key, handler) => handlers.set(key, handler)};
  registerMemoryIpc(ipc, host, runtime);
  registerDisclosureIpc(ipc, recalledTexts);
  void host.start();
  return {
    owners,
    async request(owner, action, args) {
      if (action === "set") {
        const value = args[1];
        if (!["milamem", "off"].includes(value?.backend) || value.mode !== "turn")
          throw new Error("Invalid memory setting");
        Services.prefs.setStringPref(PREF, JSON.stringify({backend: value.backend, mode: value.mode}));
        return host.applySettings();
      }
      if (action === "memory.modelResult") {
        const call = pending.get(args[0]);
        if (call?.owner === owner) call.finish(args[1]);
        return;
      }
      const channel = "skink-memory:" + action.slice(7).replace(/[A-Z]/g, c => "-" + c.toLowerCase());
      const handler = handlers.get(channel);
      if (!handler) throw new Error("Invalid memory request");
      return handler(null, ...args);
    },
    async release(owner) {
      owners.delete(owner);
      for (const call of pending.values()) if (call.owner === owner) call.finish(null);
      if (!owners.size) {
        shared = null;
        shutdown = (async () => {
          await runtime.cancel();
          await host.stop();
        })();
        await shutdown;
      }
    },
  };
}
