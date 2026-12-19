import { ShortcutMap, actions, learnable, guard, interpret, normalize, planIntent, teacherRequest } from "./directCommand.mjs";

const model = "nemotron-bolt:latest";
const label = action => action.replaceAll("_", " ");

async function ask(win, words, signal) {
  const options = {
    credentials: "omit", redirect: "error",
    signal: win.AbortSignal.any([signal, win.AbortSignal.timeout(90000)]),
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
  let lessons = Promise.resolve();
  let queued = 0;
  let edits = 0;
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
        edits++;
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
    edits++;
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

  const changed = "Page changed. Please try again.";

  host.voiceContext = () => {
    const actor = ui();
    return { actor, session: actor.sendQuery("VoiceContext").catch(() => false) };
  };

  const offlineFile = PathUtils.join(PathUtils.profileDir, "voice-history.json");
  let offline = [];
  // Leave an unreadable queue intact for recovery without blocking chat loads.
  const loaded = IOUtils.readJSON(offlineFile).then(rows => {
    if (!Array.isArray(rows) || rows.length > 64 || !rows.every(row =>
        typeof row?.session === "string" && typeof row.words === "string" && row.words.trim() &&
        new TextEncoder().encode(row.words).length <= 512 && typeof row.id === "string" &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id) && learnable.includes(row.action))) return false;
    offline = rows;
    return true;
  }, error => error.name === "NotFoundError");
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
  host.voiceDeleted = async session => {
    if (pending?.session === session) {
      pending.deleted = true;
      pending.cancel();
    }
    const rows = await host.voiceHistory(session);
    if (rows.length) await host.voiceRecorded(rows);
  };
  host.voicePrompt = (session, words, id) => {
    if (!pending || pending.id !== id || pending.cancelled || pending.started || pending.words !== words.trim() ||
        (pending.session && pending.session !== session)) return null;
    pending.started = true;
    pending.session = session;
    return pending;
  };

  // Apply observations in speech order, without holding up the next chat turn
  // while Ollama cold-starts. A manual edit invalidates outstanding lessons.
  function learn(key, words, action, signal) {
    if (queued >= 8) {
      status.textContent = "Shortcut teacher busy";
      return;
    }
    const revision = edits;
    const stale = () => signal.aborted || edits !== revision || shortcuts.hit(key);
    queued++;
    lessons = lessons.then(async () => {
      if (stale()) return;
      const teacher = await ask(win, words, signal);
      if (!stale() && teacher.action === action) {
        shortcuts.observe(key, action);
        if (shortcuts.hit(key)) await save();
      }
    }).catch(() => {
      if (!stale() && latest === key) status.textContent = "Shortcut teacher unavailable";
    }).finally(() => { queued--; });
  }

  host.isLearned = words => !guard(words) && !!shortcuts?.hit(normalize(words));

  host.previewVoice = async (words, context, signal) => {
    const { actor } = context;
    const session = await context.session;
    const browser = host.selected(), pages = browser?.skinkChat;
    if (!session || signal.aborted || pending || actor !== ui() || actor.prompt ||
        !actor.nativeVoice || !actor.proc || pages?.sessionId !== session ||
        guard(words) || words.length > 128 || host.isLearned(words)) return;
    const token = win.crypto.randomUUID(), proc = actor.proc;
    const { inputEpoch, locationEpoch, bindingId } = pages;
    const valid = () => !signal.aborted && actor === ui() && actor.proc === proc &&
      host.selected() === browser && browser.skinkChat === pages &&
      inputEpoch === pages.inputEpoch && locationEpoch === pages.locationEpoch &&
      bindingId === pages.bindingId;
    const notify = (method, params) =>
      proc.stdin.write(JSON.stringify({jsonrpc:"2.0",method,params}) + "\n");
    context.preview = { token, words, valid };
    signal.addEventListener("abort", () => {
      notify("skink/discard", { token }).catch(() => {});
    }, {once:true});
    await notify("skink/preview", { token, sessionId:session, words });
    win.performance.mark("skink-preview-start");
  };

  host.dictate = async (words, context = host.voiceContext(), signal = controller.signal) => {
    const browser = host.selected();
    const global = browser?.browsingContext.currentWindowGlobal;
    const session = browser?.offlineSession ?? await context.session;
    await ready;
    const historyAvailable = await loaded;
    const valid = () => !signal.aborted && context.actor === ui() &&
      host.selected() === browser && global === browser?.browsingContext.currentWindowGlobal;
    if (!valid() || session === false) return changed;
    const key = normalize(words);
    latest = !guard(words) && key.length <= 64 ? key : null;
    element("teach").disabled = !latest;
    element("phrase").textContent = latest ? "“" + latest + "”" : "Say a short command first.";
    status.textContent = "";
    const revision = edits;
    const entry = shortcuts.entry(key);
    const hit = latest && shortcuts.hit(key);
    let resolve;
    const finished = new Promise(r => { resolve = r; });
    if (pending) return "Chat is busy.";
    const turn = pending = {
      // This only permits a short reply after a matching tool result.
      // The normal model still chooses and requests the action.
      quick:learnable.find(action => label(action) === key || label(action) === key + " page"),
      preview:context.preview?.words === words ? context.preview : null,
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
        if (turn.deleted || (!turn.action && !valid())) return changed;
        if (browser?.offlineSession || !context.actor.nativeVoice || context.actor !== ui()) break;
        if (context.actor.prompt) {
          await sleep(100);
          continue;
        }
        const state = await context.actor.sendQuery("VoiceSubmit", {words:turn.words, session, id:turn.id});
        if (state === "accepted" || turn.started) {
          for (let j=0; j<180 && !turn.started && !turn.cancelled; j++) await sleep(50);
          if (turn.started && await finished) {
            if (!turn.action && turn.observed && !turn.multiple && edits === revision) {
              learn(key, words, turn.observed, signal);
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
      if (turn.deleted) return changed;
      if (!historyAvailable) return "Shortcut ran. Offline history unavailable.";
      if (offline.length >= 64) return "Shortcut ran. Offline history full.";
      offline.push({session,words,action:turn.action,id:turn.id});
      await storeHistory();
      return "Shortcut ran. History will sync when you reopen this chat.";
    }
    return "Shortcut ran without a chat.";
  };

  host.controlActions = [...learnable,"reload"];
  host.browserAction = async (browser, args, words, valid, speech, signal) => {
    const error = await execute(browser, args, words, valid, !!speech, true, signal);
    if (!error && speech && learnable.includes(args.action)) {
      speech.observed = args.action;
    }
    return error;
  };

  async function execute(browser, args, words, valid, voice, agent = false, signal) {
    if (!valid() || !browser || !["http","https"].includes(browser.currentURI.scheme)) return changed;
    const global = browser.browsingContext.currentWindowGlobal;
    const site = browser.currentURI.prePath;
    const session = browser.offlineSession ?? browser.skinkChat?.sessionId;
    const gate = ui();
    let automatic = false;
    const allowed = async origin => await gate.permissionsCurrent() && gate === ui() && gate.sendQuery("VoiceAllowed", { session, origin, agent, automatic });
    async function approve(tool, args, reason = false) {
      if (!valid() || !agent || !session || gate !== ui()) return false;
      const id = win.crypto.randomUUID();
      const withdraw = () => gate.sendAsyncMessage("WithdrawApproval", id);
      signal.addEventListener("abort", withdraw, { once: true });
      try {
        const choice = await gate.sendQuery("BrowserApproval", { id, session, origin: site, tool, args, reason });
        automatic = choice === "automatic";
        return (automatic || choice === "yes") && valid() && gate === ui();
      } finally {
        signal.removeEventListener("abort", withdraw);
      }
    }
    if (global.documentPrincipal.originNoSuffix !== site || !await allowed(site)) return agent ? "The agent does not have control of this page." : "This site is set to guiding only.";
    if (!valid()) return changed;
    const current = () => browser === host.selected() && !controller.signal.aborted;
    if (guard(words)) return "Please confirm that action on the page.";
    if (args.action) {
      if (!host.controlActions.includes(args.action)) return "Unsupported control.";
      if (agent && args.action === "play" && !await approve("Play media", {})) return "Playback declined.";
      if (!await allowed(site) || !valid()) return changed;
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
    const info = await send({kind:"approval",ref:target.ref});
    if (!info || typeof info !== "object") return changed;
    if (!await approve("Click", { name: info.name, url: info.url }, info.alwaysAsks)) return "Click declined.";
    const error = await send({kind:"highlight",ref:target.ref});
    if (error) return error;
    await sleep(400);
    if (!await allowed(site) || !valid()) return changed;
    return send({kind:"click",ref:target.ref});
  }
}
