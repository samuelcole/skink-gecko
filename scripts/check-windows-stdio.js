// Run only in a disposable browser's chrome context. No child option or bytes are changed.
const done = arguments[arguments.length - 1];
const [root, mode] = arguments;
const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
const { Subprocess, getSubprocessImplForTest } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const { openSkinkWindow } = ChromeUtils.importESModule("moz-src:///browser/components/BrowserContentHandler.sys.mjs");
const report = { mode, spawns: [] };
const label = error => ({ name: error?.name ?? null, code: error?.errorCode ?? error?.result ?? null });
(async () => {
  const kernel = ctypes.open("kernel32");
  const abi = ctypes.winapi_abi;
  const { int32_t: BOOL, uint32_t: DWORD, voidptr_t: HANDLE } = ctypes;
  const get = kernel.declare("GetStdHandle", abi, HANDLE, DWORD);
  const set = kernel.declare("SetStdHandle", abi, BOOL, DWORD, HANDLE);
  const closeHandle = kernel.declare("CloseHandle", abi, BOOL, HANDLE);
  const create = kernel.declare("CreateFileW", abi, HANDLE, ctypes.jschar.ptr, DWORD, DWORD,
    HANDLE, DWORD, DWORD, HANDLE);
  const openProcess = kernel.declare("OpenProcess", abi, HANDLE, DWORD, BOOL, DWORD);
  const getExitCode = kernel.declare("GetExitCodeProcess", abi, BOOL, HANDLE, DWORD.ptr);
  const waitForSingleObject = kernel.declare("WaitForSingleObject", abi, DWORD, HANDLE, DWORD);
  const absent = HANDLE();
  const invalid = ctypes.cast(ctypes.intptr_t(-1), HANDLE);
  const kind = p => p.isNull() ? "NULL" : String(p) === String(invalid) ? "INVALID_HANDLE_VALUE" : "valid";
  const slots = [0xfffffff6, 0xfffffff5, 0xfffffff4];
  const snapshot = () => slots.map(slot => kind(get(slot)));
  const impl = getSubprocessImplForTest();
  const call = impl.call;
  const cleanup = [];
  let nul, win;
  try {
    report.original = snapshot();
    if (!report.original.every(state => state === "NULL")) return;
    if (mode === "D") {
      nul = create("NUL", 0x40000000, 3, absent, 3, 0x80, absent);
      if (kind(nul) !== "valid") throw new Error("open NUL failed: " + ctypes.winLastError);
      if (!set(slots[2], nul)) throw new Error("SetStdHandle failed: " + ctypes.winLastError);
    }
    report.handles = snapshot();
    Services.env.set("SKINK_AGENT_SERVICE_DIR", root);
    const { paths } = ChromeUtils.importESModule("resource:///actors/SkinkUIParent.sys.mjs");
    if (paths().dir !== root || paths().testRoot) throw new Error("store isolation failed");
    if (mode === "B") {
      const { startWithDiscardedStderr } = ChromeUtils.importESModule("resource:///actors/SkinkSubprocess.sys.mjs");
      report.overlayModuleLoaded = typeof startWithDiscardedStderr === "function";
    }
    impl.call = async function(options) {
      if (!/\\bin\\skink-agent\.exe$/i.test(options.command)) return call.call(this, options);
      const entry = { stderr: options.stderr, stage: "requested", events: [] };
      report.spawns.push(entry);
      let proc;
      try {
        proc = await call.call(this, options);
        entry.stage = "started";
      } catch (error) {
        entry.stage = "rejected";
        entry.events.push({ call: "spawn", error: label(error) });
        throw error;
      }
      proc.wait().then(({exitCode}) => { entry.exitCode = exitCode; }, () => {});
      if (mode !== "C") return proc;
      const native = openProcess(0x101000, false, proc.pid); // SYNCHRONIZE | QUERY_LIMITED_INFORMATION
      if (native.isNull()) entry.nativeExitQueryError = ctypes.winLastError;
      const read = proc.stdout.readString;
      let first = true;
      proc.stdout.readString = async function(...args) {
        if (!first) return read.apply(this, args);
        first = false;
        const event = { call: "stdout.readString", requestedBytes: args[0] ?? null };
        entry.events.push(event);
        try {
          const value = await read.apply(this, args);
          event.outcome = value ? "bytes" : "EOF";
          event.byteLength = new TextEncoder().encode(value).length;
          event.exactReady = value === "skink-agent 0.2.0\n";
          return value;
        } catch (error) {
          event.outcome = "error";
          event.error = label(error);
          event.eof = error?.errorCode === Subprocess.ERROR_END_OF_FILE;
          throw error;
        }
      };
      const kill = proc.kill;
      proc.kill = function(...args) {
        entry.events.push({ call: "kill", observedExitCode: entry.exitCode ?? null });
        const event = entry.events.at(-1);
        if (!native.isNull()) {
          const ended = waitForSingleObject(native, 0);
          if (ended === 0 || ended === 258) {
            event.exitedBeforeKill = ended === 0;
            const code = DWORD();
            if (event.exitedBeforeKill && getExitCode(native, code.address())) event.nativeExitCode = code.value;
          }
        }
        return kill.apply(this, args);
      };
      cleanup.push(() => {
        proc.stdout.readString = read;
        proc.kill = kill;
        if (!native.isNull()) closeHandle(native);
      });
      return proc;
    };
    win = openSkinkWindow();
    const until = Date.now() + 12000;
    while (!win.closed && Date.now() < until) {
      report.phase = win.document.querySelector('[data-testid="agent-status"]')?.dataset.state ?? null;
      if (["ready", "unavailable", "closed"].includes(report.phase)) break;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    report.nativeLock = await IOUtils.exists(PathUtils.join(root, "native", "chats.json.lock"));
    // Restore hooks before closing the window; do not include teardown in C.
    if (mode === "C") await new Promise(resolve => setTimeout(resolve, 80));
  } finally {
    impl.call = call;
    cleanup.forEach(release => release());
    if (win && !win.closed) win.close();
    if (nul && kind(nul) === "valid") { set(slots[2], absent); closeHandle(nul); }
    kernel.close();
  }
})().then(() => done(report), error => {
  report.failure = String(error?.message).match(/^(?:open NUL failed: \d+|SetStdHandle failed: \d+|store isolation failed)$/)?.[0] ?? label(error);
  done(report);
});
