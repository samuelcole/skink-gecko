/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { LocalDictation } from "./dictationMic.ts";
import { pageFullscreen } from "./dictationVisibility.ts";
import { microphoneChoices, microphoneLevel, MICROPHONE_TEST_MS, settingsMicrophone, type Microphone } from "./microphoneSettings.ts";

type MicUse = { abort: AbortController; close?: () => void };
type Phase = "allowing" | "starting" | "testing" | "idle";

/** Goose's microphone chooser and five-second test, in the Skink Settings row. */
export function MicrophoneSelector({ source }: { source: LocalDictation }) {
  const media = navigator.mediaDevices;
  const [selected, select] = useState(() => source.preferredMic?.() ?? "");
  const [devices, setDevices] = useState<Microphone[]>([]);
  const [access, setAccess] = useState(false);
  const [osAllows, setOsAllows] = useState(() => source.microphoneStatus?.() === "allowed");
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [level, setLevel] = useState(0);
  const active = useRef<MicUse | null>(null);
  const available = useRef(false);
  const probed = useRef(false);
  const read = useRef(0);

  const refresh = useCallback(async () => {
    const revision = ++read.current;
    try {
      const status = source.microphoneStatus?.() ?? "allowed";
      const all = await media.enumerateDevices();
      if (!available.current || read.current !== revision) return;
      setOsAllows(status === "allowed");
      setDevices(microphoneChoices(all));
      setAccess(status === "allowed" && (probed.current || all.some(d => d.kind === "audioinput" && d.label)));
    } catch {
      if (available.current && read.current === revision) {
        setAccess(false);
        setError("Couldn’t check available microphones.");
      }
    }
  }, [media, source]);

  const release = useCallback(() => {
    const use = active.current;
    active.current = null;
    use?.abort.abort();
    use?.close?.();
  }, []);

  useLayoutEffect(() => {
    available.current = true;
    void refresh();
    const changed = () => { void refresh(); };
    media?.addEventListener("devicechange", changed);
    window.addEventListener("focus", changed);
    window.addEventListener("pagehide", release);
    return () => {
      available.current = false;
      ++read.current;
      release();
      window.removeEventListener("pagehide", release);
      window.removeEventListener("focus", changed);
      media?.removeEventListener("devicechange", changed);
    };
  }, [media, refresh, release]);

  function stopTest() {
    release();
    setPhase("idle");
    setLevel(0);
  }

  const listed = devices.some(device => device.id === selected);
  async function start(test: boolean) {
    if (pageFullscreen() || active.current) return;
    const use: MicUse = { abort: new AbortController() };
    active.current = use;
    const { signal } = use.abort;
    setPhase(test ? "starting" : "allowing");
    setError("");
    try {
      const stream = await settingsMicrophone(source, media, test && listed ? selected : undefined, signal);
      let ctx: AudioContext | undefined;
      let frame = 0;
      let end: ReturnType<typeof setTimeout> | undefined;
      const tracks = stream.getTracks();
      const lost = () => {
        if (active.current !== use) return;
        stopTest();
        setError("The microphone was disconnected.");
        void refresh();
      };
      use.close = () => {
        if (!use.close) return;
        use.close = undefined;
        cancelAnimationFrame(frame);
        clearTimeout(end);
        for (const track of tracks) {
          track.removeEventListener("ended", lost);
          track.stop();
        }
        void ctx?.close().catch(() => {});
      };
      if (signal.aborted) { use.close(); return; }
      if (pageFullscreen()) { stopTest(); return; }
      if (!test) {
        probed.current = true;
        stopTest();
        await refresh();
        return;
      }
      for (const track of tracks) track.addEventListener("ended", lost);
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const wave = new Uint8Array(analyser.fftSize);
      const poll = () => {
        if (signal.aborted || pageFullscreen()) return;
        analyser.getByteTimeDomainData(wave);
        setLevel(microphoneLevel(wave));
        frame = requestAnimationFrame(poll);
      };
      setPhase("testing");
      frame = requestAnimationFrame(poll);
      end = setTimeout(stopTest, MICROPHONE_TEST_MS);
      await ctx.resume();
    } catch (error) {
      if (signal.aborted) return;
      stopTest();
      setError(error instanceof DOMException && error.name === "NotAllowedError" ?
        "Allow Skink to use the microphone in System Settings." : "Couldn’t open the microphone. Check your input device.");
    }
  }

  return (
    <section className="skink-microphone" data-testid="settings-microphone" aria-labelledby="skink-microphone-title">
      <div className="skink-setting">
        <div>
          <h3 id="skink-microphone-title">Microphone</h3>
          <p>{access || osAllows ? "Used for dictation on this Mac." : "Allow access to choose a microphone for dictation."}</p>
        </div>
        {access || phase === "starting" || phase === "testing" ? (
          <div className="skink-mic-actions">
            <select aria-label="Microphone" value={listed ? selected : ""} disabled={phase !== "idle"}
              onChange={event => {
                const id = event.target.value;
                try {
                  source.setPreferredMic?.(id || null);
                  select(id);
                  setError("");
                } catch { setError("Couldn’t save the microphone choice."); }
              }}>
              <option value="">System default</option>
              {devices.map(device => <option value={device.id} key={device.id}>{device.label}</option>)}
            </select>
            <button type="button" className="skink-plain" onClick={() => phase === "idle" ? void start(true) : stopTest()}>
              {phase === "idle" ? "Test" : "Stop"}
            </button>
          </div>
        ) : (
          <button type="button" className="skink-plain" onClick={() => void start(false)} disabled={phase !== "idle"}>
            {phase === "allowing" ? (osAllows ? "Opening…" : "Asking…") : (osAllows ? "Show microphones" : "Allow access")}
          </button>
        )}
      </div>
      {access && selected && !listed && <p className="skink-mic-detail">The chosen microphone isn’t connected. Using the system default.</p>}
      {phase === "starting" && <p className="skink-mic-detail" role="status">Opening microphone…</p>}
      {phase === "testing" && <div className="skink-mic-test">
        <label htmlFor="skink-microphone-level">Speak to test your microphone (5 seconds).</label>
        <meter id="skink-microphone-level" min={0} max={1} value={level} />
      </div>}
      <p className="skink-mic-detail skink-mic-error" role="alert">{error}</p>
    </section>
  );
}
