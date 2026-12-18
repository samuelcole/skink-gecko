/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const providers = {
  openai: {url: "https://api.openai.com/v1/audio/transcriptions", model: "whisper-1"},
  groq: {url: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-large-v3-turbo"},
  elevenlabs: {url: "https://api.elevenlabs.io/v1/speech-to-text", model: "scribe_v1"},
};
const keyFor = name => name.toUpperCase() + "_API_KEY";
const secrets = new Set(Object.keys(providers).map(keyFor));
const settings = new Set(["voice_dictation_provider", "voice_dictation_preferred_mic", "GOOSE_LIVE_VOICE_ENABLED"]);
const pref = key => "skink.voice." + key;
const cipher = () => Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
const setting = key => JSON.parse(Services.prefs.getStringPref(pref(key), "null"));

function apiKey(provider) {
  const key = keyFor(provider);
  const saved = JSON.parse(cipher().decryptString(Services.prefs.getStringPref(pref(key))));
  if (!saved.value || saved.key !== key) throw new Error("Voice key unavailable");
  return saved.value;
}

// Audio belongs to the browser microphone session. Keep keys and recordings
// out of the local text agent's config/read-all and chat history.
export class VoiceServices {
  controller = new AbortController();

  handles(method, params) {
    return method.startsWith("session/live-voice/") || method.startsWith("dictation/") ||
      (method.startsWith("config/") && (secrets.has(params.key) || settings.has(params.key)));
  }

  async request(win, method, params) {
    const {key, value} = params;
    if (method === "config/read" && settings.has(key)) return {value: setting(key)};
    if (method === "config/remove" && secrets.has(key)) {
      Services.prefs.clearUserPref(pref(key));
      return {};
    }
    if (method === "config/upsert") {
      if (secrets.has(key) && params.isSecret && typeof value === "string" && value.trim()) {
        Services.prefs.setStringPref(pref(key), cipher().encryptString(JSON.stringify({key, value})));
      } else if (settings.has(key) && !params.isSecret) {
        Services.prefs.setStringPref(pref(key), JSON.stringify(value));
      } else {
        throw new Error("Invalid voice setting");
      }
      return {};
    }
    if (method === "dictation/config") {
      return {providers: Object.fromEntries(Object.entries(providers).map(([name, {model}]) => [
        name, {configured: Services.prefs.prefHasUserValue(pref(keyFor(name))), configKey: keyFor(name),
          description: model, usesProviderConfig: false, availableModels: []},
      ]))};
    }
    const enabled = setting("GOOSE_LIVE_VOICE_ENABLED") === true &&
      Services.prefs.prefHasUserValue(pref("OPENAI_API_KEY"));
    if (method === "session/live-voice/availability") {
      return enabled ? {status:"ready", message:""} :
        {status:"unavailable", message:"Enable live voice and configure an OpenAI key in Chat settings."};
    }
    if (method === "session/live-voice/stop") {
      if (this.active?.session === params.sessionId && this.active?.id === params.interactionId)
        this.active = null;
      return {};
    }
    const post = async (url, headers, body) => {
      const response = await win.fetch(url, {
        method: "POST", headers, body, credentials: "omit", redirect: "error",
        signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(30000)]),
      });
      if (!response.ok) throw new Error("Voice service unavailable");
      return response.json();
    };
    if (method === "dictation/transcribe") {
      const {provider, audio, mimeType} = params;
      if (!Object.hasOwn(providers, provider) || setting("voice_dictation_provider") !== provider ||
          mimeType !== "audio/wav" || typeof audio !== "string" || audio.length > 69905068)
        throw new Error("Invalid audio");
      const bytes = Uint8Array.fromBase64(audio);
      if (bytes.length > 50 * 1024 * 1024) throw new Error("Recording too large");
      const {url, model} = providers[provider];
      const eleven = provider === "elevenlabs";
      const form = new win.FormData();
      form.append(eleven ? "model_id" : "model", model);
      form.append("file", new win.Blob([bytes], {type: mimeType}), "audio.wav");
      const headers = eleven ? {"xi-api-key": apiKey(provider)} : {Authorization: "Bearer " + apiKey(provider)};
      const {text} = await post(url, headers, form);
      if (typeof text !== "string") throw new Error("Missing transcript");
      return {text};
    }
    if (method === "session/live-voice/start" && enabled && typeof params.sessionId === "string" &&
        typeof params.offerSdp === "string" && params.offerSdp.length < 65536) {
      const answer = await post("https://api.openai.com/v1/live/sessions",
        {"Content-Type":"application/json", Authorization:"Bearer " + apiKey("openai")},
        JSON.stringify({
          session: {model:"gpt-live-1", instructions:params.instructions ?? "", input:[],
            audio:{output:{voice:"marin"}}},
          transport: {type:"webrtc", sdp:params.offerSdp},
        }));
      if (!answer.session?.id || typeof answer.transport?.sdp !== "string" || !answer.transport.sdp)
        throw new Error("Invalid live response");
      this.active = {session:params.sessionId, id:crypto.randomUUID()};
      return {interactionId:this.active.id, answerSdp:answer.transport.sdp};
    }
    throw new Error("Unsupported audio operation");
  }
}
