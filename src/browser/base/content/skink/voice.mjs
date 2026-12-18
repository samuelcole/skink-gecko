import { ShortcutMap, actions, learnable, guard, interpret, normalize, planIntent, teacherRequest } from "./directCommand.mjs";

const model = "nemotron-bolt:latest";
const label = action => action.replaceAll("_", " ");

async function ask(win, words, signal) {
  const options = {
    credentials: "omit", redirect: "error",
    signal: win.AbortSignal.any([signal, win.AbortSignal.timeout(30000)]),
  };
  const base = "http://127.0.0.1:11434/api/";
  const tags = await win.fetch(base + "tags", options);
  if (!tags.ok || !(await tags.json()).models.some(m => m.name === model &&
      m.details?.format === "gguf" && !m.remote_host && !m.remote_model)) throw new Error("Model unavailable");
  const response = await win.fetch(base + "chat", {
    ...options, method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(teacherRequest(model, words)),
  });
  if (!response.ok) throw new Error("Local model unavailable");
  const data = await response.json();
  const answer = JSON.parse(data.message.content);
  if (!actions.includes(answer?.action)) throw new Error("Unknown voice action");
  return answer;
}

export function installVoice(host, win) {
  const element = id => win.document.getElementById(id);
  const file = PathUtils.join(PathUtils.profileDir, "voice-shortcuts.json");
  const status = element("learning");
  const list = element("shortcuts");
  element("manageVoice").onclick = () => { element("voicePanel").hidden = !element("voicePanel").hidden; };
  const editor = element("correction");
  let shortcuts;
  let latest;
  let writes = Promise.resolve();
  let offered;
  let pending;
  let controller = new win.AbortController();
  const ready = IOUtils.readJSON(file).catch(error => {
    if (error.name !== "NotFoundError") status.textContent = "Could not read shortcuts.";
    return [];
  }).then(rows => {
    shortcuts = new ShortcutMap(rows);
    render();
  });
  function render() {
    list.replaceChildren();
    for (const [key, action] of shortcuts.saved()) {
      const row = win.document.createElementNS("http://www.w3.org/1999/xhtml", "div");
      const forget = win.document.createElementNS("http://www.w3.org/1999/xhtml", "button");
      forget.textContent = "Forget";
      forget.onclick = () => {
        shortcuts.forget(key);
        save();
      };
      row.append(forget, " “" + key + "” → " + label(action));
      if (shortcuts.entry(key).corrected) row.append(" (your correction)");
      list.append(row);
    }
    if (!list.childElementCount) list.textContent = "No saved shortcuts yet.";
  }
  function save() {
    render();
    const rows = shortcuts.saved();
    writes = writes.then(() => IOUtils.writeJSON(file, rows, { tmpPath: file + ".tmp" }))
      .catch(() => { status.textContent = "Could not save shortcuts."; });
    return writes;
  }
  for (const action of learnable) {
    const option = win.document.createElementNS("http://www.w3.org/1999/xhtml", "option");
    option.value = action;
    option.textContent = label(action);
    editor.append(option);
  }
  element("teach").onclick = async () => {
    const key = latest;
    const action = editor.value;
    if (!key || !action || !win.confirm("Remember “" + key + "” as " + label(action) + "?")) return;
    if (!shortcuts.correct(key, action)) {
      status.textContent = "Forget an old shortcut first.";
      return;
    }
    status.textContent = "Remembered · " + label(action);
    await save();
  };
  host.cancelVoice = () => {
    pending?.cancel();
    controller.abort();
    controller = new win.AbortController();
    offered = null;
    latest = null;
    element("phrase").textContent = "Say a short command first.";
    element("teach").disabled = true;
    element("reviews").replaceChildren();
    status.textContent = "";
  };
  win.addEventListener("unload", host.cancelVoice, { once: true });
  const sleep = ms => new Promise(resolve => win.setTimeout(resolve, ms));
  const ui = () => element("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
  const allowed = origin => ui().sendQuery("VoiceAllowed", origin);
  const changed = "Page changed. Please try again.";

  host.voiceContext = () => {
    const actor = ui();
    return { actor, session: actor.sendQuery("VoiceContext").catch(() => false) };
  };

  const offlineFile = PathUtils.join(PathUtils.profileDir, "voice-history.json");
  let offline = [];
  const loaded = IOUtils.readJSON(offlineFile).then(rows => { offline = rows; }, error => {
    if (error.name !== "NotFoundError") throw error;
  });
  function storeHistory() {
    const snapshot = offline.slice();
    writes = writes.catch(() => {}).then(() => IOUtils.writeJSON(offlineFile, snapshot, {tmpPath: offlineFile + ".tmp"}));
    return writes;
  }
  host.voiceHistory = async session => {
    await loaded;
    return offline.filter(row => row.session === session);
  };
  host.voiceRecorded = async rows => {
    const ids = new Set(rows.map(row => row.id));
    offline = offline.filter(row => !ids.has(row.id));
    await storeHistory();
  };
  host.voicePrompt = (session, words, id) => {
    if (!pending || pending.id !== id || pending.cancelled || pending.started || pending.words !== words.trim() ||
        (pending.session && pending.session !== session)) return null;
    pending.started = true;
    pending.session = session;
    return pending;
  };

  host.dictate = async (words, context = host.voiceContext(), signal = controller.signal) => {
    const browser = host.selected();
    const global = browser?.browsingContext.currentWindowGlobal;
    const session = browser?.offlineSession ?? await context.session;
    await ready;
    const valid = () => !signal.aborted && context.actor === ui() &&
      host.selected() === browser && global === browser?.browsingContext.currentWindowGlobal;
    if (!valid() || session === false) return changed;
    const key = normalize(words);
    latest = !guard(words) && key.length <= 64 ? key : null;
    element("teach").disabled = !latest;
    element("phrase").textContent = latest ? "“" + latest + "”" : "Say a short command first.";
    status.textContent = "";
    const entry = shortcuts.entry(key);
    const hit = latest && shortcuts.hit(key);
    let resolve;
    const finished = new Promise(r => { resolve = r; });
    if (pending) return "Chat is busy.";
    const turn = pending = {
      id:win.crypto.randomUUID(), session, words:words.trim(), valid, browser, key, entry,
      cancel() { this.cancelled = true; resolve(false); },
      finish(ok) { resolve(ok); },
    };
    try {
      if (hit && browser) {
        if ((!browser.offlineSession && await ui().sendQuery("VoiceContext") !== session) || !valid()) return changed;
        const error = await execute(browser, {action:hit}, words, valid, true);
        if (error) return error;
        turn.action = hit;
        const prediction = ask(win, words, signal);
        status.textContent = "Shortcut · " + label(hit);
        // No executor is reachable from a review. A late reply can only affect
        // the same entry it saw when the command began.
        prediction.then(other => {
          if (signal.aborted || shortcuts.entry(key) !== entry) return;
          if (other.action !== hit) {
            const reviews = element("reviews");
            const row = win.document.createElementNS("http://www.w3.org/1999/xhtml", "div");
            row.textContent = "“" + key + "” ran " + label(hit) + " · Nemotron suggested " + label(other.action);
            reviews.prepend(row);
            if (reviews.childElementCount > 5) reviews.lastElementChild.remove();
          }
          if (shortcuts.review(key, entry, other.action)) {
            save();
            if (latest === key) status.textContent = "Forgot “" + key + "” · Nemotron suggested " + label(other.action);
          } else if (latest === key) {
            status.textContent += other.action === hit ? " · agreed" : " · Nemotron suggested " + label(other.action);
          }
        }).catch(() => {
          if (latest === key) status.textContent += " · review unavailable";
        });

      }
      for (let i = 0; i < 50 && !signal.aborted; i++) {
        if (!turn.action && !valid()) return changed;
        if (browser?.offlineSession || !context.actor.nativeVoice || context.actor !== ui()) break;
        const state = await context.actor.sendQuery("VoiceSubmit", {words:turn.words, session, id:turn.id});
        if (state === "accepted" || turn.started) {
          for (let j=0; j<180 && !turn.started && !turn.cancelled; j++) await sleep(50);
          if (turn.started && await finished) {
            if (!turn.action && turn.observed && !turn.multiple && shortcuts.entry(key) === entry) {
              const teacher = await ask(win, words, signal).catch(() => null);
              if (!signal.aborted && shortcuts.entry(key) === entry && teacher?.action === turn.observed) {
                shortcuts.observe(key, turn.observed);
                if (shortcuts.hit(key)) await save();
              } else if (!teacher && !signal.aborted) {
                status.textContent = "Shortcut teacher unavailable";
              }
            }
            return "In chat";
          }
          break;
        }
        if (state !== "busy") break;
        await sleep(100);
      }
    } finally {
      pending = null;
    }
    if (!turn.action) return browser?.offlineSession || !context.actor.nativeVoice
      ? "This needs a connected local agent."
      : "Open an idle local chat with an empty input.";
    if (session) {
      await loaded;
      if (offline.length >= 64) return "Shortcut ran. Offline history full.";
      offline.push({session,words,action:turn.action,id:win.crypto.randomUUID()});
      await storeHistory();
      return "Shortcut ran. History will sync when you reopen this chat.";
    }
    return "Shortcut ran without a chat.";
  };

  host.controlActions = [...learnable,"reload"];
  host.browserAction = async (browser, args, words, valid, speech) => {
    const error = await execute(browser, args, words, valid, !!speech);
    if (!error && speech && learnable.includes(args.action)) {
      speech.observed = args.action;
    }
    return error;
  };

  async function execute(browser, args, words, valid, voice) {
    if (!valid() || !browser || !["http","https"].includes(browser.currentURI.scheme)) return changed;
    const global = browser.browsingContext.currentWindowGlobal;
    const site = browser.currentURI.prePath;
    if (global.documentPrincipal.originNoSuffix !== site || !await allowed(site)) return "This site is set to guiding only.";
    if (!valid()) return changed;
    const current = () => browser === host.selected() && !controller.signal.aborted;
    if (guard(words)) return "Please confirm that action on the page.";
    if (args.action) {
      if (!host.controlActions.includes(args.action)) return "Unsupported control.";
      if (voice && args.action === "play" && !shortcuts.hit(normalize(words)) &&
          !win.confirm("Allow playback on " + site + "?")) return "Playback declined.";
      if (!valid()) return changed;
      const step = interpret(words,args).intent;
      if (step.kind === "zoom") {
        const previous = browser.fullZoom;
        browser.fullZoom = step.change === "reset" ? 1 :
          Math.min(3, Math.max(0.3, browser.fullZoom + (step.change === "in" ? 0.1 : -0.1)));
        return browser.fullZoom === previous ? "Zoom unchanged." : "";
      }
      if (step.kind === "history") {
        if (step.action === "reload") {
          browser.reload();
          return "";
        }
        const back = step.action === "back";
        if (!(back ? browser.canGoBackIgnoringUserInteraction : browser.canGoForward))
          return "No history in that direction.";
        const history = browser.browsingContext.sessionHistory;
        const before = history.index;
        if (back) browser.goBack(false);
        else browser.goForward(false);
        // A history traversal can replace the document. Count only a confirmed
        // index change in the requested direction on the original tab.
        for (let i = 0; i < 40; i++) {
          if (!current()) return changed;
          if (back ? history.index < before : history.index > before) return "";
          await sleep(50);
        }
        return "Could not verify navigation.";
      }
      const actor = global.getActor("SkinkPage");
      const send = data => valid() ? actor.sendQuery("Skink:Voice", {...data,spokenPlay:voice && step.action==="play"}) : changed;
      if (["media", "scroll"].includes(step.kind)) return send(step);

    }
    const actor = global.getActor("SkinkPage");
    const send = data => valid() ? actor.sendQuery("Skink:Voice", data) : changed;
    const pick = args.pick;
    const last = offered;
    offered = null;
    let intent;
    if (pick) {
      if (!Number.isInteger(pick) || !last || last.global !== global) return "Please name the target again.";
      intent = {kind:"pick",number:pick};
    } else {
      if (typeof args.target !== "string" || !normalize(args.target) || guard(args.target)) return "Please name the control.";
      intent = {kind:"open", phrase:args.target};
    }
    const outline = pick ? "" : await actor.sendQuery("Skink:VoiceSnapshot", {resultsOnly:false});
    if (!valid()) return changed;
    const plan = planIntent(intent,outline,last?.candidates ?? []);
    if (plan.kind === "ask") {
      offered = {global,candidates:plan.candidates};
      return "Which one? " + plan.candidates.map((c,i) => (i+1) + ". " + c.name).join(" · ");
    }
    if (!plan.target || guard(plan.target.name)) return "No safe matching control found.";
    const target = plan.target;
    if (!win.confirm("Click “" + target.name + "” on " + site + "?")) return "Click declined.";
    const error = await send({kind:"highlight",ref:target.ref});
    if (error) return error;
    await sleep(400);
    if (!valid() || !await allowed(site)) return changed;
    return send({kind:"click",ref:target.ref});
  }
}
