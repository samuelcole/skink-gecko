export async function line(proc) {
  let value = "";
  while (!value.endsWith("\n")) {
    const part = await proc.stdout.readString();
    if (!part || value.length > 8192) throw new Error("Transcription stopped");
    value += part;
  }
  return value.trim();
}

export function encode(samples) {
  const buffer = new ArrayBuffer(4 + samples.byteLength);
  new DataView(buffer).setUint32(0, samples.length, true);
  new Float32Array(buffer, 4).set(samples);
  return buffer;
}

// At 16 kHz, voiced vowels repeat about every 40–230 samples. Look for
// sustained periodic energy, not isolated loud frames from keyboard impacts.
export function hasSpeech(samples) {
  const powers = [];
  for (let start = 230; start + 320 <= samples.length; start += 160) {
    let power = 0;
    for (let i = start; i < start + 320; i++) power += samples[i] ** 2;
    powers.push(power);
  }
  // Compare with the quieter part of this clip so continuous hum doesn't
  // qualify as speech when a transient raises the overall peak.
  if (powers.length < 7) return false;
  const floor = powers.toSorted((a, b) => a - b)[Math.floor(powers.length / 4)];
  const threshold = Math.max(320 * 0.0025 ** 2, 4 * floor);
  let consecutive = 0;
  for (const [frame, power] of powers.entries()) {
    const start = 230 + frame * 160;
    let voiced = false;
    if (power > threshold) {
      for (let lag = 40; lag <= 230; lag += 2) {
        let product = 0;
        let previous = 0;
        for (let i = start; i < start + 320; i++) {
          product += samples[i] * samples[i - lag];
          previous += samples[i - lag] ** 2;
        }
        if (2 * product > 0.62 * (power + previous)) {
          voiced = true;
          break;
        }
      }
    }
    consecutive = voiced ? consecutive + 1 : 0;
    if (consecutive >= 7) return true;
  }
  return false;
}

const DEVICE = Services.appinfo.OS === "Darwin" ? "this Mac" : "this computer";

export function installDictation(win, host) {
  const button = win.document.getElementById("listen");
  const status = win.document.getElementById("heard");
  const dir = PathUtils.join(Services.dirsvc.get("GreD", Ci.nsIFile).path, "bin", "parakeet");
  let current;

  function stop(message = "") {
    current?.abort();
    current = null;
    status.textContent = message;
    button.textContent = "Voice commands";
    button.setAttribute("aria-pressed", "false");
    host.cancelVoice();
  }

  async function listen(signal) {
    status.textContent = "Preparing Parakeet…";
    signal.throwIfAborted();
    const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    const proc = await Subprocess.call({
      command: PathUtils.join(dir, "recognize"),
      arguments: [PathUtils.join(dir, "p110")],
      environment: { PATH: "/usr/bin:/bin" },
    });
    if (signal.aborted) return proc.kill();
    signal.addEventListener("abort", () => proc.kill(), { once: true });
    if (await line(proc) !== "ready") throw new Error("Could not load model");
    signal.throwIfAborted();
    // Warm the decoder before indicating that speech can start.
    await proc.stdin.write(encode(new Float32Array(16000)));
    await line(proc);
    signal.throwIfAborted();
    const stream = await win.navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    const release = () => stream.getTracks().forEach(t => t.stop());
    if (signal.aborted) return release();
    signal.addEventListener("abort", release, { once: true });
    const ctx = new win.AudioContext();
    signal.addEventListener("abort", () => ctx.close(), { once: true });
    const input = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    input.connect(processor);
    processor.connect(ctx.destination);
    await ctx.resume();
    signal.throwIfAborted();
    let started = false;
    let decoding = Promise.resolve();
    let sending = Promise.resolve();
    let outstanding = 0;
    let waiting = 0;
    let latest = "";
    let context;
    const showQueue = () => {
      status.textContent = "Listening · " + waiting + " queued · " + latest;
    };
    function enqueue(words, page, chat, last) {
      latest = words;
      waiting++;
      showQueue();
      sending = sending.then(async () => {
        if (signal.aborted) return;
        waiting--;
        if (waiting) showQueue();
        else status.textContent = "Listening · " + words;
        let result;
        try {
          if (page !== active()) {
            result = "Page changed. Please try again.";
          } else {
            result = await host.dictate(words, chat, signal);
          }
        } catch (error) {
          result = "Chat unavailable. Please try again.";
        } finally {
          chat.releasePreview?.();
          outstanding--;
        }
        if (signal.aborted) return;
        if (!waiting) status.textContent = words + " — " + result;
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
          if (signal.aborted) return;
          win.performance.measure("skink-command-frame", { start: last });
        }));
      });
    }
    const adaptive = Services.prefs.getBoolPref("skink.voice.adaptive", false);
    const speculate = Services.prefs.getBoolPref("skink.voice.preview", false);
    let draft;
    signal.addEventListener("abort", () => draft?.controller.abort(), {once:true});
    let frames = [];
    let voiced = 0;
    let last = 0;
    let discarding = false;
    let documentAtStart;
    const active = () => host.selected()?.browsingContext.currentWindowGlobal;
    const levels = [];
    processor.onaudioprocess = event => {
      if (signal.aborted) return;
      const block = event.inputBuffer.getChannelData(0);
      const now = win.performance.now();
      // Quiet headsets may never reach the normal speech threshold. Track
      // background power over roughly two seconds, including pauses.
      const power = block.reduce((sum, v) => sum + v * v, 0) / block.length;
      if (!started) {
        if (power === 0) {
          if (!levels.length) status.textContent = "Waiting for microphone signal. Check your input device.";
        } else {
          started = true;
          status.textContent = "Listening on " + DEVICE;
        }
      }
      const floor = levels.length < 8 ? 0 : levels.toSorted((a, b) => a - b)[Math.floor(levels.length / 5)];
      levels.push(power);
      if (levels.length > 2 * ctx.sampleRate / block.length) levels.shift();
      const loud = power > Math.min(0.015 ** 2, Math.max(0.003 ** 2, 4 * floor));
      // Never interpret the tail of an overlong utterance as a new command.
      if (discarding) {
        if (loud) last = now;
        if (now - last >= 550) {
          discarding = false;
          status.textContent = "Listening · Please repeat a shorter command.";
        }
        return;
      }
      if (loud) {
        if (!voiced) { documentAtStart = active(); context = host.voiceContext(); }
        if (draft) {
          draft.controller.abort();
          draft = null;
        }
        voiced++;
        last = now;
      }
      frames.push(block.slice());
      if (!voiced && frames.length > 5) frames.shift();
      if (frames.length * block.length > 18 * ctx.sampleRate) {
        draft?.controller.abort();
        draft = null;
        frames = [];
        voiced = 0;
        discarding = true;
        status.textContent = "Command too long. Pause, then try again.";
        return;
      }
      if (!voiced) return;
      const quiet = now - last;
      const speech = voiced * block.length / ctx.sampleRate;
      if (quiet < 550 && (adaptive || speculate) && !draft && !outstanding &&
          quiet >= 170 && speech >= 0.12 && frames.length * block.length <= 4 * ctx.sampleRate) {
        const candidate = draft = {controller:new win.AbortController()};
        const chat = context, page = documentAtStart, clip = frames.slice();
        const cancelled = candidate.controller.signal;
        decoding = decoding.then(async () => {
          if (cancelled.aborted || signal.aborted) return;
          const words = await decode(clip, block.length, true);
          if (!words || cancelled.aborted || signal.aborted || active() !== page || draft !== candidate) return;
          candidate.words = words;
          if (speculate) host.previewVoice(words, chat, cancelled).catch(() => {});
        }).catch(() => {
          if (!signal.aborted) stop("Voice command failed. Try again.");
        });
      }
      const fast = adaptive && speech < 1.5 && draft?.words && host.isLearned(draft.words);
      if (quiet < (fast ? 410 : 550)) return;
      const clip = frames, candidate = draft;
      draft = null;
      frames = [];
      voiced = 0;
      if (speech < 0.12) return;
      if (outstanding >= 12) {
        candidate?.controller.abort();
        status.textContent = "Queue full. Please repeat that later.";
        return;
      }
      outstanding++;
      const page = documentAtStart, chat = context, ended = last, size = block.length;
      if (candidate) {
        const cancel = () => candidate.controller.abort();
        signal.addEventListener("abort", cancel, {once:true});
        candidate.controller.signal.addEventListener("abort", () => signal.removeEventListener("abort", cancel), {once:true});
        chat.releasePreview = cancel;
      }
      decoding = decoding.then(async () => {
        if (signal.aborted) return;
        const words = await decode(clip, size, false);
        if (signal.aborted) return;
        if (!words || candidate?.words !== words || page !== active()) chat.releasePreview?.();
        if (!words?.trim()) { outstanding--; return; }
        win.performance.measure("skink-voice-ready", {start:ended});
        enqueue(words, page, chat, ended);
      }).catch(() => {
        if (!signal.aborted) stop("Voice command failed. Try again.");
      });
    };
    async function decode(clip, size, preview) {
        const offline = new win.OfflineAudioContext(1, Math.ceil(clip.length * size * 16000 / ctx.sampleRate), 16000);
        const source = offline.createBufferSource();
        const captured = offline.createBuffer(1, clip.length * size, ctx.sampleRate);
        clip.forEach((f, i) => captured.copyToChannel(f, 0, i * size));
        source.buffer = captured;
        source.connect(offline.destination);
        source.start();
        const audio = await offline.startRendering();
        const samples = audio.getChannelData(0);
        if (signal.aborted) return;
        if (!hasSpeech(samples)) return "";
        const start = win.performance.now();
        await proc.stdin.write(encode(samples));
        const words = await line(proc);
        win.performance.measure(preview ? "skink-early-decode" : "skink-transcription", {start});
        return words;
    }
  }
  button.onclick = () => {
    if (current) return stop();
    current = new win.AbortController();
    const { signal } = current;
    button.textContent = "Stop listening";
    button.setAttribute("aria-pressed", "true");
    listen(signal).catch(() => {
      if (!signal.aborted) stop("Could not start voice. Check Parakeet and microphone access.");
    });
  };
  win.addEventListener("unload", () => stop(), { once: true });
}
