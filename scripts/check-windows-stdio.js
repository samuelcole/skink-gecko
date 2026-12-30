// Run only in the chrome context of a disposable Windows browser process.
const done = arguments[arguments.length - 1];
const root = arguments[0];
const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
const { getSubprocessImplForTest } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const { openSkinkWindow } = ChromeUtils.importESModule("moz-src:///browser/components/BrowserContentHandler.sys.mjs");
const report = {};
(async () => {
  const kernel = ctypes.open("kernel32");
  const abi = ctypes.winapi_abi;
  const { int32_t: BOOL, uint32_t: DWORD, voidptr_t: HANDLE } = ctypes;
  const get = kernel.declare("GetStdHandle", abi, HANDLE, DWORD);
  const set = kernel.declare("SetStdHandle", abi, BOOL, DWORD, HANDLE);
  const closeHandle = kernel.declare("CloseHandle", abi, BOOL, HANDLE);
  const create = kernel.declare("CreateFileW", abi, HANDLE, ctypes.jschar.ptr, DWORD, DWORD,
    HANDLE, DWORD, DWORD, HANDLE);
  const absent = HANDLE();
  const invalid = ctypes.cast(ctypes.intptr_t(-1), HANDLE);
  const kind = p => p.isNull() ? "NULL" : String(p) === String(invalid) ? "INVALID_HANDLE_VALUE" : "valid";
  const slots = [0xfffffff6, 0xfffffff5, 0xfffffff4]; // STD_INPUT, STD_OUTPUT, STD_ERROR.
  const snapshot = () => slots.map(slot => kind(get(slot)));
  const original = slots.map(slot => get(slot));
  const impl = getSubprocessImplForTest();
  const call = impl.call;
  const originalRoot = Services.env.exists("SKINK_AGENT_SERVICE_DIR") ? Services.env.get("SKINK_AGENT_SERVICE_DIR") : null;
  let nul, probeWindow, current;
  report.original = snapshot();
  try {
    // The worker ultimately duplicates this handle for the child in ignore mode.
    nul = create("NUL", 0x40000000, 3, absent, 3, 0x80, absent);
    if (kind(nul) !== "valid") throw new Error("open NUL failed: " + ctypes.winLastError);
    impl.call = async function(options) {
      if (!current || !/\\bin\\skink-agent\.exe$/i.test(options.command)) return call.call(this, options);
      const entry = { stderr: options.stderr, stage: "spawn requested" };
      current.spawns.push(entry);
      try {
        const proc = await call.call(this, options);
        entry.stage = "started";
        proc.wait().then(({exitCode}) => { entry.exitCode = exitCode; }, () => {});
        return proc;
      } catch (error) {
        entry.stage = "rejected";
        entry.error = String(error?.message).match(/^Failed to (?:create process|create pipe|set job limits|set IOCP|attach process to job object)(?:: 0x[0-9a-f]+)?$/i)?.[0] ?? error?.name;
        entry.code = error?.errorCode ?? error?.result ?? null;
        throw error;
      }
    };
    for (const mode of ["shell", "absent", "nul"]) {
      current = report[mode] = { spawns: [] };
      Services.env.set("SKINK_AGENT_SERVICE_DIR", PathUtils.join(root, mode));
      if (mode !== "shell") {
        slots.forEach((slot, i) => {
          if (!set(slot, mode === "nul" && i === 2 ? nul : absent)) throw new Error("SetStdHandle failed: " + ctypes.winLastError);
        });
      }
      current.handles = snapshot();
      const expected = mode === "nul" ? "valid" : "NULL";
      if (mode !== "shell" && (current.handles[0] !== "NULL" || current.handles[1] !== "NULL" || current.handles[2] !== expected)) {
        throw new Error("unexpected process standard handles");
      }
      probeWindow = openSkinkWindow();
      const until = Date.now() + 12000;
      while (!probeWindow.closed && Date.now() < until) {
        current.phase = probeWindow.document.querySelector('[data-testid="agent-status"]')?.dataset.state ?? null;
        if (["ready", "unavailable", "closed"].includes(current.phase)) break;
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      current.nativeLock = await IOUtils.exists(PathUtils.join(root, mode, "native", "chats.json.lock"));
      probeWindow.close();
      probeWindow = null;
      // Allow the first window's disconnect to run before changing process state again.
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  } finally {
    current = null;
    impl.call = call;
    slots.forEach((slot, i) => set(slot, original[i]));
    if (nul && kind(nul) === "valid") closeHandle(nul);
    Services.env.set("SKINK_AGENT_SERVICE_DIR", originalRoot ?? "");
    if (probeWindow && !probeWindow.closed) probeWindow.close();
    kernel.close();
  }
})().then(() => done(report), error => {
  report.failure = String(error?.message).match(/^(?:open NUL failed: \d+|SetStdHandle failed: \d+|unexpected process standard handles)$/)?.[0] ?? error?.name;
  done(report);
});
