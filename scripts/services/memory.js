/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {createMemoryHost, registerMemoryIpc, withPackagedDefault} from "skink/memory/memoryHost";
import {registerDisclosureIpc} from "skink/memory/disclosureGuard";
import {recalledTexts} from "skink/memory/recalledLedger";

const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
const join = (...args) => PathUtils.join(...args);
const PREF = "skink.ui.skinkMemory";
const settings = () => withPackagedDefault(JSON.parse(Services.prefs.getStringPref(PREF, "null")), true);

class Runtime {
  state = {state: "not-installed"};
  status = () => this.state;
  onStatus = fn => { this.notify = fn; };
  serverBinary = () => join(this.venv, "bin", "skink-memory");

  constructor(root, env) {
    this.env = env;
    this.cache = join(root, "hf-cache");
    this.root = join(root, "runtime");
    this.venv = join(this.root, "venv");
    this.resource = join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "skink-memory-runtime");
    this.marker = join(this.root, "installed");
  }

  async initialize() {
    const lock = join(this.resource, "uv.lock");
    if (!await IOUtils.exists(lock)) return;
    this.hash = await IOUtils.computeHexDigest(lock, "sha256");
    if (await IOUtils.exists(this.marker) && await IOUtils.exists(this.serverBinary()) &&
        await IOUtils.readUTF8(this.marker) === this.hash) this.state = {state: "installed"};
  }

  async run(command, args, extra) {
    if (this.cancelled) return;
    const proc = await Subprocess.call({command, arguments: args, environment: {...this.env, ...extra}, stderr: "pipe"});
    this.proc = proc;
    if (this.cancelled) await proc.kill();
    const drain = async pipe => { while ((await pipe.read()).byteLength) {} };
    const [status] = await Promise.all([proc.wait(), drain(proc.stdout), drain(proc.stderr)]);
    this.proc = null;
    if (status.exitCode) throw new Error("Memory setup failed");
  }

  async install() {
    this.state = {state: "installing", step: "python"};
    if (!this.hash) throw new Error("Missing packaged memory runtime");
    await IOUtils.makeDirectory(this.root, {permissions: 0o700});
    await IOUtils.remove(this.marker, {ignoreAbsent: true});
    await IOUtils.remove(this.venv, {recursive: true, ignoreAbsent: true});
    this.state.step = "packages";
    await this.run(join(this.resource, "bin", "uv"), ["sync", "--frozen", "--project", this.resource], {
      UV_PROJECT_ENVIRONMENT: this.venv, UV_PYTHON_INSTALL_DIR: join(this.root, "python"),
      UV_PYTHON_PREFERENCE: "only-managed", UV_NO_CACHE: "1", UV_NO_CONFIG: "1",
    });
    if (this.cancelled) return;
    this.state.step = "model";
    await this.run(join(this.venv, "bin", "python"), ["-c",
      "from sentence_transformers import SentenceTransformer; SentenceTransformer('sentence-transformers/all-MiniLM-L6-v2')"
    ], {HF_HOME: this.cache});
    if (this.cancelled) return;
    await IOUtils.writeUTF8(this.marker, this.hash);
    this.state = {state: "installed"};
    this.notify(this.state);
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
    await this.proc?.kill();
    await this.task;
    this.state = {state: "not-installed"};
  }
}

let shared;
export function memoryServices(owner) {
  shared ??= createServices();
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
        await runtime.cancel();
        await host.stop();
      }
    },
  };
}
