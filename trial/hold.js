// Runs in a sandbox that belongs to no window, so it goes on when the last one closes.
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const sleep = ms => new Promise(done => setTimeout(done, ms));
const SHELL = "skink:app";
const win = () => Services.wm.getMostRecentWindow(SHELL);
const pages = new Map(); // name -> its <browser>, wherever that is now
let holder = null; // the windowless browser
let survives = false;
const log = [];

const base = w => w.docShell.treeOwner.QueryInterface(Ci.nsIInterfaceRequestor).getInterface(Ci.nsIBaseWindow);

async function until(what, label, ms = 20000) {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    let value = null;
    try { value = await what(); } catch (e) { log.push(`${label}: ${e}`); }
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${label}`);
  }
}

// Calls that don't need the page to have been in front.
const ask = (name, message, data = {}) => Promise.race([
  pages.get(name).browsingContext.currentWindowGlobal.getActor("SkinkPage").sendQuery(message, data),
  sleep(10000).then(() => { throw new Error(`${name} gave no answer to ${message}`); }),
]);

async function open(name, first, then) {
  const w = win();
  w.browserDOMWindow.openURI(Services.io.newURI(first), null, 0, 0, Services.scriptSecurityManager.createNullPrincipal({}));
  const b = [...w.document.getElementById("panes").children].at(-1);
  pages.set(name, b);
  const at = url => until(() => b.currentURI?.spec === url && !b.webProgress.isLoadingDocument, `${name} at ${url}`);
  await at(first);
  b.fixupAndLoadURIString(then, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
  await at(then);
  return state(name);
}

function state(name) {
  const b = pages.get(name);
  if (!b?.browsingContext) return { gone: true };
  const history = b.browsingContext.sessionHistory;
  return {
    connected: !!b?.isConnected, browserId: b?.browserId, contextId: b?.browsingContext?.id,
    url: b?.currentURI?.spec, history: [history?.index, history?.count], active: b?.docShellIsActive,
    inWindow: !!b?.isConnected && b.documentGlobal === win(),
  };
}

// Skink's own page tools: read the outline, find the thing by its name, do one step.
async function step(name, label, action) {
  const read = await ask(name, "Skink:Outline");
  const line = read?.outline.split("\n").find(l => l.includes(label) && /\[ref=\w+\]/.test(l));
  if (!line) return { ok: false, reason: "not in the outline", outline: read?.outline };
  const ref = line.match(/\[ref=(\w+)\]/)[1];
  // Release 6 takes a plain list.
  const found = await ask(name, "Skink:ActTargets", { refs: [ref], options: [null] })
    .catch(() => ask(name, "Skink:ActTargets", [ref]));
  const done = await ask(name, "Skink:ActStep", { step: { ref, ...action }, expect: found.targets[0], approved: true, aside: true });
  return { ...done, line: line.trim() };
}

// Reads and presses with the page as it is, then with the page told it's in front.
// Neither draws anything or takes the keyboard.
async function useTools(name) {
  const b = pages.get(name), was = b.docShellIsActive, out = {};
  const read = await ask(name, "Skink:Read");
  out.read = read.text.includes("Count");
  for (const active of [false, true]) {
    b.docShellIsActive = active;
    await sleep(1500);
    try { out[active ? "active" : "quiet"] = await step(name, "Press me", { do: "click" }); } catch (e) { out[active ? "active" : "quiet"] = { error: `${e}` }; }
    await sleep(700);
  }
  // A page behind another one is also hidden by its window's own style.
  if (!out.active.ok && b.style.visibility === "hidden") {
    b.style.visibility = "visible";
    await sleep(1500);
    try { out.uncovered = await step(name, "Press me", { do: "click" }); } catch (e) { out.uncovered = { error: `${e}` }; }
    await sleep(700);
    b.style.visibility = "hidden";
  }
  b.docShellIsActive = was;
  return out;
}

// Moves a page between two browser elements, and says so if it didn't move:
// swapDocShells swallows the error.
function move(from, to) {
  const id = from.browserId;
  let error = null;
  const real = from.swapFrameLoaders;
  from.swapFrameLoaders = function (other) {
    try { return real.call(this, other); } catch (e) { error = e; throw e; }
  };
  from.swapDocShells(to);
  delete from.swapFrameLoaders;
  if (error || to.browserId !== id) throw new Error(`The page didn't move: ${error}`);
}

async function makeHolder(mostly) {
  holder = Services.appShell.createWindowlessBrowser(true,
    Ci.nsIWebBrowserChrome.CHROME_REMOTE_WINDOW | Ci.nsIWebBrowserChrome.CHROME_FISSION_WINDOW);
  holder.browsingContext.useGlobalHistory = false;
  const url = "chrome://global/content/win.xhtml";
  holder.loadURI(Services.io.newURI(url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await until(() => holder.document?.documentURI === url && holder.document.readyState === "complete", "the holder");
  // A frame loader with a browserDOMWindow won't swap with one that has none.
  holder.document.documentGlobal.browserDOMWindow = mostly;
}

async function slot(doc, parent, like) {
  const b = doc.createXULElement("browser");
  for (const { name, value } of like.attributes) {
    if (!["style", "nodefaultsrc", "remoteType"].includes(name)) b.setAttribute(name, value);
  }
  b.setAttribute("remoteType", like.remoteType);
  const { width, height } = like.getBoundingClientRect();
  b.style.cssText = `min-width:${Math.round(width) || 1024}px;min-height:${Math.round(height) || 768}px;`;
  parent.append(b);
  b.getBoundingClientRect();
  await until(() => b.browsingContext?.currentWindowGlobal && b.frameLoader, "an empty place for the page");
  return b;
}

let reset = false;
const ways = {
  // Nothing held: what Skink does today.
  T: { closing: () => true },
  // The same window, hidden.
  H: {
    closing(w) {
      for (const b of pages.values()) b.docShellIsActive = false;
      base(w).visibility = false;
      return false;
    },
    async back() {
      const w = win();
      base(w).visibility = true;
      w.focus();
      for (const b of pages.values()) b.docShellIsActive = b.style.visibility !== "hidden";
    },
  },
  // No window at all: the pages move to a browser that has none.
  N: {
    async closing(w) {
      await makeHolder(w.browserDOMWindow);
      for (const [name, b] of pages) {
        const to = await slot(holder.document, holder.document.documentElement, b);
        move(b, to);
        to.docShellIsActive = false;
        pages.set(name, to);
      }
      // Not the closing window's: it would keep all of it in memory.
      holder.document.documentGlobal.browserDOMWindow = {
        QueryInterface: ChromeUtils.generateQI(["nsIBrowserDOMWindow"]), canClose: () => true, tabCount: 0,
      };
      return true;
    },
    async back() {
      const { openSkinkWindow } = ChromeUtils.importESModule("moz-src:///browser/components/BrowserContentHandler.sys.mjs");
      // The older Linux package doesn't share its own. This is the same call.
      if (openSkinkWindow) openSkinkWindow();
      else Services.ww.openWindow(null, "chrome://browser/content/skink/next/shell.xhtml", "_blank", "chrome,all,dialog=no,resizable,remote,fission", null);
      const w = await until(() => win()?.document.readyState === "complete" && win().browserDOMWindow && win(), "a new window");
      // All the places first. Skink's find bar listens to the page in front, and
      // can't let go of one that has been swapped since.
      const made = [];
      for (const name of pages.keys()) {
        w.browserDOMWindow.openURI(Services.io.newURI("about:blank"), null, 0, 0, Services.scriptSecurityManager.createNullPrincipal({}));
        const place = w.document.getElementById("panes").lastElementChild;
        await until(() => place.browsingContext?.currentWindowGlobal && place.isRemoteBrowser && !place.webProgress.isLoadingDocument, `a pane for ${name}`);
        place.getBoundingClientRect();
        made.push(place);
      }
      for (const [name, b] of [...pages]) {
        const place = made.shift();
        move(b, place);
        // The place was already being drawn, so only the page that came in has to be told.
        const front = place.style.visibility !== "hidden";
        place.docShellIsActive = place.renderLayers = false;
        place.docShellIsActive = place.renderLayers = front;
        pages.set(name, place);
      }
      holder.close();
      holder = null;
      // Does a fresh start for Firefox's drawing bring the pages' own back?
      if (reset) w.windowUtils.triggerDeviceReset();
    },
  },
};

// Answers the window's own close, however it was asked for.
const closes = [];
function hold(way) {
  const w = win();
  if (way !== "T" && Services.appinfo.OS !== "Darwin") {
    Services.startup.enterLastWindowClosingSurvivalArea();
    survives = true;
  }
  let going = false, done = false;
  // The close button sends "close". Cmd-W and the Close menu call window.close(),
  // which sends only "DOMWindowClose". A page's own close has that page as its target.
  const onClose = async e => {
    if (e.target !== w && e.target !== w.document) return;
    closes.push(e.type);
    if (way === "T" || done) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (going) return;
    going = true;
    try {
      done = await ways[way].closing(w);
      if (done) w.close();
    } catch (error) { log.push(`closing: ${error}\n${error.stack}`); }
    going = false;
  };
  w.addEventListener("close", onClose, true);
  w.addEventListener("DOMWindowClose", onClose, true);
}

// A window on show for a moment, which whoever watches the screen has to notice.
async function flash(ms) {
  const w = Services.ww.openWindow(null, "chrome://global/content/win.xhtml", "_blank", "chrome,dialog=no,width=300,height=200", null);
  await until(() => w.document.readyState === "complete", "the flash");
  await sleep(ms);
  w.close();
}

const back = (way, fresh) => { reset = fresh; return ways[way].back(); };

// The same event a close button sends. Only for runs with no screen.
function pretendClose() {
  const w = win();
  if (w.dispatchEvent(new w.Event("close", { bubbles: true, cancelable: true }))) w.close();
}

// The Mac's own red button, pressed as AppKit presses it. Another program isn't
// allowed to click in a machine nobody has given that permission.
function redButton() {
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const objc = ctypes.open("/usr/lib/libobjc.A.dylib"), id = ctypes.voidptr_t;
  const sel = name => objc.declare("sel_registerName", ctypes.default_abi, id, ctypes.char.ptr)(name);
  const send = objc.declare("objc_msgSend", ctypes.default_abi, id, id, id);
  const sendInt = objc.declare("objc_msgSend", ctypes.default_abi, id, id, id, ctypes.long);
  const sendId = objc.declare("objc_msgSend", ctypes.default_abi, id, id, id, id);
  let at = id(ctypes.UInt64("0x" + base(win()).nativeHandle.replace(/0x/g, "")));
  const button = sendInt(at, sel("standardWindowButton:"), 0);
  if (button.isNull()) throw new Error("The window has no red button");
  setTimeout(() => sendId(button, sel("performClick:"), id(0)), 0);
  return send(button, sel("isEnabled")).isNull() ? "off" : "on";
}

function front() {
  Cc["@mozilla.org/widget/macdocksupport;1"].getService(Ci.nsIMacDockSupport).activateApplication(true);
  win().focus();
}
const commandW = () => win().windowUtils.sendNativeKeyEvent(0, 13, 0x4000, "w", "w");

// A picture of the app's own window, which it may take without permission.
function ownPicture(path) {
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const P = ctypes.voidptr_t, U = ctypes.uint32_t, abi = ctypes.default_abi, D = ctypes.double;
  const cf = ctypes.open("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
  const cg = ctypes.open("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
  const io = ctypes.open("/System/Library/Frameworks/ImageIO.framework/ImageIO");
  const objc = ctypes.open("/usr/lib/libobjc.A.dylib");
  const sel = objc.declare("sel_registerName", abi, P, ctypes.char.ptr);
  const number = objc.declare("objc_msgSend", abi, ctypes.long, P, P);
  const at = P(ctypes.UInt64("0x" + base(win()).nativeHandle.replace(/0x/g, "")));
  const Rect = new ctypes.StructType("Rect", [{ x: D }, { y: D }, { w: D }, { h: D }]);
  const text = cf.declare("CFStringCreateWithCString", abi, P, P, ctypes.char.ptr, U);
  const url = cf.declare("CFURLCreateWithFileSystemPath", abi, P, P, P, ctypes.long, ctypes.bool)(P(0), text(P(0), path, 0x08000100), 0, false);
  const image = cg.declare("CGWindowListCreateImage", abi, P, Rect, U, U, U)(Rect(Infinity, Infinity, 0, 0), 8, Number(number(at, sel("windowNumber"))), 1);
  if (image.isNull()) return "no picture";
  const to = io.declare("CGImageDestinationCreateWithURL", abi, P, P, P, ctypes.size_t, P)(url, text(P(0), "public.png", 0x08000100), 1, P(0));
  io.declare("CGImageDestinationAddImage", abi, ctypes.void_t, P, P, P)(to, image, P(0));
  return String(io.declare("CGImageDestinationFinalize", abi, ctypes.bool, P)(to));
}

// What Firefox itself counts as a window, and as visible.
function windows() {
  return [...Services.wm.getEnumerator(null)].map(w => ({
    type: w.document.documentElement.getAttribute("windowtype"), hidden: w.document.hidden,
  }));
}

async function memory() {
  const info = await ChromeUtils.requestProcInfo();
  const mb = n => Math.round(n / 1048576 * 10) / 10;
  return { app: mb(info.memory), children: info.children.map(c => [c.type, c.origin ?? "", mb(c.memory)]),
    total: mb(info.children.reduce((sum, c) => sum + c.memory, info.memory)) };
}

(async () => {
  for (;;) {
    let job;
    try {
      job = await (await fetch(`${ORIGIN}/job`, { method: "POST" })).json();
    } catch { await sleep(300); continue; }
    if (!job.code) continue;
    let answer;
    try {
      answer = { value: await Cu.evalInSandbox(`(async () => { ${job.code} })()`, globalThis, null, "chrome://browser/content/job.js", 1) };
    } catch (e) { answer = { error: `${e}\n${e?.stack ?? ""}` }; }
    await fetch(`${ORIGIN}/done/${job.id}`, { method: "POST", body: JSON.stringify(answer) ?? "{}" }).catch(() => {});
  }
})();
