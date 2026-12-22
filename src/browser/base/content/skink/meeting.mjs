import { encode, hasSpeech, line } from "./dictation.mjs";

const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
const dir = PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "bin", "parakeet");
const DEVICE = Services.appinfo.OS === "Darwin" ? "this Mac" : "this device";

async function launch(name, args, signal) {
  signal.throwIfAborted();
  const proc = await Subprocess.call({
    command: PathUtils.join(dir, name), arguments: args, environment: { PATH: "/usr/bin:/bin" },
  });
  const kill = () => proc.kill(0).catch(() => {});
  if (signal.aborted) kill();
  else signal.addEventListener("abort", kill, { once: true });
  signal.throwIfAborted();
  return proc;
}

async function microphone(win, signal, feed, fail) {
  const stream = await win.navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const release = () => stream.getTracks().forEach(track => track.stop());
  if (signal.aborted) return release();
  signal.addEventListener("abort", release, { once: true });
  stream.getAudioTracks()[0].onended = fail;
  const ctx = new win.AudioContext();
  signal.addEventListener("abort", () => ctx.close(), { once: true });
  const processor = ctx.createScriptProcessor(2048, 1, 1);
  ctx.createMediaStreamSource(stream).connect(processor);
  processor.connect(ctx.destination);
  const ratio = ctx.sampleRate / 16000;
  processor.onaudioprocess = event => {
    const input = event.inputBuffer.getChannelData(0);
    const samples = new Float32Array(Math.floor(input.length / ratio));
    for (let i = 0; i < samples.length; i++) samples[i] = input[Math.floor(i * ratio)];
    feed(samples);
  };
  await ctx.resume();
}

async function macAudio(signal, feed, fail) {
  const proc = await launch("meeting-audio", [], signal);
  if (await proc.stdout.readString(5) !== "ready") throw new Error("Mac audio unavailable");
  (async () => {
    while (!signal.aborted) feed(new Float32Array(await proc.stdout.read(4096)));
  })().catch(fail);
}

async function summarize(win, text) {
  const chat = win.document.getElementById("chat");
  const actor = chat.browsingContext.currentWindowGlobal.getActor("SkinkUI");
  while (text.length > 6000) {
    const notes = [];
    for (let i = 0; i < text.length; i += 6000) {
      notes.push(await actor.summarizeMeeting(text.slice(i, i + 6000)));
    }
    const shorter = notes.join("\n");
    if (shorter.length >= text.length) throw new Error("Summary too long");
    text = shorter;
  }
  return actor.summarizeMeeting(text);
}

export function installMeeting(win) {
  const get = id => win.document.getElementById(id);
  const toggle = get("meeting");
  const panel = get("meetingPanel");
  const source = get("meetingSource");
  const reminder = get("meetingReminder");
  const start = get("meetingStart");
  const stop = get("meetingStop");
  const status = get("meetingStatus");
  const transcript = get("meetingTranscript");
  const notes = get("meetingNotes");
  const retry = get("meetingRetry");
  const listen = get("listen");
  toggle.hidden = false;

  function reset() {
    start.hidden = reminder.hidden = source.disabled = toggle.disabled = false;
    stop.hidden = true;
    toggle.textContent = transcript.textContent ? "Clear meeting" : "Meeting";
  }

  function clear() {
    status.textContent = notes.textContent = transcript.textContent = "";
    retry.hidden = true;
    source.value = "mic";
    reset();
  }

  toggle.onclick = () => {
    clear();
    panel.hidden = !panel.hidden;
    if (!panel.hidden) source.focus();
  };

  retry.onclick = async () => {
    retry.hidden = start.hidden = reminder.hidden = source.disabled = toggle.disabled = true;
    status.textContent = "Summarizing on " + DEVICE + "…";
    try {
      notes.textContent = await summarize(win, transcript.textContent);
      status.textContent = "Meeting summary";
    } catch (error) {
      status.textContent = error.name === "SkinkNotEnoughMemory" ? error.message
        : "Summary unavailable. Try again when the local model is idle.";
      retry.hidden = false;
    } finally {
      reset();
    }
  };

  start.onclick = async () => {
    if (panel.hidden || start.hidden) return;
    if (listen.getAttribute("aria-pressed") === "true") {
      status.textContent = "Stop voice commands first.";
      return;
    }
    const mode = source.value;
    if (!["mic", "mac", "both"].includes(mode)) return;
    retry.hidden = start.hidden = reminder.hidden = source.disabled = toggle.disabled = listen.disabled = true;
    notes.textContent = transcript.textContent = "";
    stop.hidden = false;
    stop.focus();
    status.textContent = "Starting meeting audio…";
    const capture = new win.AbortController();
    const decoder = new win.AbortController();
    const { signal } = capture;
    const unload = () => {
      capture.abort();
      decoder.abort();
    };
    win.addEventListener("pagehide", unload, { once: true });
    win.addEventListener("unload", unload, { once: true });
    let proc;
    let recording = false;
    let pending = Promise.resolve();
    let queued = 0;
    let incomplete = false;
    const flushes = [];

    async function finish(failed) {
      if (signal.aborted) return;
      capture.abort();
      stop.hidden = true;
      stop.onclick = null;
      listen.disabled = false;
      status.textContent = "Audio stopped. Finishing transcript…";
      if (recording) for (const flush of flushes) flush();
      else decoder.abort();
      await pending;
      decoder.abort();
      win.removeEventListener("pagehide", unload);
      win.removeEventListener("unload", unload);
      if (failed || incomplete) {
        status.textContent = "Recording interrupted. Check audio access and Parakeet. Transcript may be incomplete.";
        retry.hidden = !transcript.textContent;
      } else if (transcript.textContent) {
        return retry.onclick();
      } else {
        status.textContent = recording ? "Stopped. No speech detected." : "Canceled.";
      }
      reset();
    }

    const fail = () => finish(true);
    stop.onclick = () => finish(false);
    function channel(label) {
      // Keep sources separate so simultaneous speech is never mixed down.
      const buffer = new Float32Array(16000 * 12);
      let used = 0;
      function flush() {
        if (!used) return;
        const samples = buffer.slice(0, used);
        used = 0;
        if (!hasSpeech(samples)) return;
        if (queued >= 6) {
          incomplete = true;
          fail();
          return;
        }
        queued++;
        pending = pending.then(async () => {
          await proc.stdin.write(encode(samples));
          const words = await line(proc);
          queued--;
          if (words) transcript.textContent += label + " · " + words + "\n";
        }).catch(() => {
          incomplete = true;
          decoder.abort();
          fail();
        });
      }
      flushes.push(flush);
      return samples => {
        if (signal.aborted || !recording) return;
        if (used + samples.length > buffer.length) flush();
        buffer.set(samples, used);
        used += samples.length;
      };
    }

    try {
      proc = await launch("recognize", [PathUtils.join(dir, "p110")], decoder.signal);
      proc.wait().then(fail, fail);
      if (await line(proc) !== "ready") return fail();
      signal.throwIfAborted();
      if (mode !== "mac") await microphone(win, signal, channel("Microphone"), fail);
      if (mode !== "mic") await macAudio(signal, channel("Mac audio"), fail);
      signal.throwIfAborted();
      recording = true;
      status.textContent = "Recording · " + source.selectedOptions[0].textContent;
    } catch {
      fail();
    }
  };
  clear();
}
