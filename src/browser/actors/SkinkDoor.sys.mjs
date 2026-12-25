/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Who may come in from a phone, and what passes. This file holds only the
// rules: it opens no port and reads no file, so all of it runs in node too.
//
// - The computer proves itself first. The picture that a phone is paired with
//   holds the fingerprint of its key, and the phone sends nothing, the code
//   included, to anything that can't sign with it. Another program could have
//   the port while Skink is closed.
// - What passes then is sealed with keys made for that one time, which nobody in
//   between has, nor a program that takes the port later.
// - A phone is paired with a code that Skink shows on the computer. It makes a
//   key of its own, which never leaves it, and the computer keeps the public half.
// - After that it proves it has the key, each time it comes back.
// - A visit lasts until the person has done nothing for a while, in memory only.
// - Every refusal reads the same. Nothing about tasks, or about which phones
//   are paired, is said to anyone who hasn't proved a key.
//
// What a phone may ask of the agent isn't decided here: the agent does that.

const CODE_MS = 5 * 60 * 1000;
const NONCE_MS = 60 * 1000;
const VISIT_MS = 15 * 60 * 1000;
const TRIES = 5; // wrong codes before it has to be shown again
const MAX_NONCES = 64;
const MAX_PHONES = 8;
const MAX_BODY = 64 * 1024;
const MAX_HEAD = 16 * 1024;
const MAX_WAITING = 8 * 1024 * 1024; // said to a phone that hasn't begun to listen
// No letters or digits that look alike. 32 of them, so that a byte's low five bits choose evenly.
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CURVE = { name: "ECDSA", namedCurve: "P-256" };
const AGREE = { name: "ECDH", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };

export function base64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
// Null for anything else, or for another length than it should have.
function fromBase64(text, length) {
  if (typeof text !== "string" || !/^[\w-]+$/.test(text) || text.length % 4 === 1) return null;
  const bytes = bytesFrom(atob(text.replaceAll("-", "+").replaceAll("_", "/")));
  return length === undefined || bytes.length === length ? bytes : null;
}

function bytesFrom(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}
export const textOf = bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytesFrom(bytes));

// The request in `bytes`, null while there's more to come. Throws at anything
// that two readers could read in two ways.
export function readRequest(bytes) {
  const end = bytes.indexOf("\r\n\r\n");
  if (end > MAX_HEAD || (end < 0 && bytes.length > MAX_HEAD)) throw new Error("Too long");
  if (end < 0) return null;
  const [first, ...lines] = bytes.slice(0, end).split("\r\n");
  const [, method, path] = /^([A-Z]{1,10}) (\/[!-~]{0,500}) HTTP\/1\.[01]$/.exec(first) ?? [];
  if (!method) throw new Error("Not a request");
  const headers = Object.create(null);
  for (const line of lines) {
    const [, name, value] = /^([!#$%&'*+.^_`|~\w-]+):[ \t]*([\t -~\x80-\xff]*)$/.exec(line) ?? [];
    if (!name) throw new Error("Not a header");
    const key = name.toLowerCase();
    if (key in headers && ["host", "origin", "authorization", "content-length", "content-type"].includes(key)) throw new Error("Said twice");
    headers[key] = value.trim();
  }
  const length = headers["content-length"] ?? "0";
  if (headers["transfer-encoding"] !== undefined || !/^\d{1,6}$/.test(length) || Number(length) > MAX_BODY) throw new Error("Body refused");
  const start = end + 4;
  if (bytes.length < start + Number(length)) return null;
  return { method, path, headers, body: textOf(bytes.slice(start, start + Number(length))) };
}

// What each side signs, about the one time it's for. The page builds the same bytes.
const signed = (who, parts) => new TextEncoder().encode([`skink ${who} 2`, ...parts].join("\n"));
export const computerSigns = ({ origin, host, theirs, mine, nonce }) => signed("computer", [origin, host, theirs, mine, nonce]);
export const phoneSigns = ({ origin, host, phone, theirs, mine, nonce }) => signed("phone", [origin, host, phone, theirs, mine, nonce]);

/** What's sealed on one side can be opened only on the other, once, and in the
 * order it was sealed. `key` is this side's own, and `other` the public half of
 * the other side's: both were made for this one time. */
export async function makeChannel({ crypto, key, other, nonce, side }) {
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", other, AGREE, false, []) }, key, 256);
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  const way = to => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: nonce, info: new TextEncoder().encode("skink to " + to) },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const [out, into] = await Promise.all((side === "computer" ? ["phone", "computer"] : ["computer", "phone"]).map(way));
  const counted = n => {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setUint32(8, n);
    return { name: "AES-GCM", iv };
  };
  let sealed = 0, opened = 0;
  return {
    async seal(text) {
      return base64(new Uint8Array(await crypto.subtle.encrypt(counted(sealed++), out, new TextEncoder().encode(text))));
    },
    async open(box) {
      const n = opened, bytes = fromBase64(box);
      const text = new TextDecoder().decode(await crypto.subtle.decrypt(counted(n), into, bytes ?? new Uint8Array()));
      if (n !== opened) throw new Error("Opened before");
      opened++;
      return text;
    },
  };
}

/** Which phones wrote in which tasks, for Remove. */
export function makeWriters() {
  const tasks = new Map(); // task -> the phones, also one whose words were refused
  return {
    wrote(session, phone) {
      tasks.set(session, (tasks.get(session) ?? new Set()).add(phone));
    },
    has: session => tasks.has(session),
    /** The tasks this phone wrote in. Nobody's words from before count there any more. */
    leave(phone) {
      const theirs = [...tasks].filter(([, phones]) => phones.has(phone)).map(([session]) => session);
      for (const session of theirs) tasks.delete(session);
      return theirs;
    },
  };
}

/**
 * @param {object} options
 * @param {Crypto} options.crypto
 * @param {string} options.origin The one site whose page may come in.
 * @param {string} options.host The name the phone reaches this computer by.
 * @param {{key: string, sign: CryptoKey}} options.computer This computer's own key: its public half, and the other.
 * @param {string} [options.login] Whose devices may come, as Tailscale says it.
 *   Only one check more: a program on this computer can say anything.
 * @param {{id: string, name: string, key: string}[]} options.phones Those paired before.
 * @param {(phones: object[]) => Promise<void>} options.save
 * @param {(phone: object, deliver: (line: string) => void, over: () => void) => {send(line: string): void, close(): void}} options.enter
 *   Connects one visit to the agent.
 * @param {() => number} [options.now]
 */
export function makeDoor({ crypto, origin, host, computer, login = "", phones, save, enter, now = Date.now }) {
  let paired = phones.map(phone => ({ ...phone }));
  let code = null; // {text, until, left}
  let saving = Promise.resolve();
  const nonces = new Map(); // nonce -> {until, channel, theirs, mine}
  const visits = new Map(); // token -> {phone, until, link, channel, waiting, deliver}

  const random = length => crypto.getRandomValues(new Uint8Array(length));
  const reply = (status, body) => ({ status, body, headers: {
    "Access-Control-Allow-Origin": origin, "Cache-Control": "no-store", Vary: "Origin" } });
  const refused = () => reply(403, { error: "refused" });

  function leave(token, why = null) {
    const visit = visits.get(token);
    if (!visit) return;
    visits.delete(token);
    visit.link.close();
    if (why) pass(visit, JSON.stringify({ over: why }), () => true).then(() => visit.end?.());
    else visit.end?.();
  }

  // One after the other, so that they come in the order they're sealed.
  function pass(visit, line, still = () => [...visits.values()].includes(visit)) {
    visit.passing = visit.passing.then(async () => {
      if (!still()) return;
      const box = await visit.channel.seal(line);
      if (still()) visit.deliver?.(box);
    }).catch(() => {});
    return visit.passing;
  }

  function expire() {
    const time = now();
    for (const [nonce, { until }] of nonces) if (until <= time) nonces.delete(nonce);
    for (const [token, visit] of visits) if (visit.until <= time) leave(token, "quiet");
    if (code && code.until <= time) code = null;
  }

  function store(next) {
    // One at a time, so that a removal is never undone by a slower save.
    const done = saving.then(() => save(next.map(phone => ({ ...phone }))));
    saving = done.catch(() => {});
    return done;
  }

  // The computer goes first. Anyone may ask, and learns only that it's this one.
  async function hello({ key: theirs }) {
    const other = fromBase64(theirs, 65), nonce = random(32);
    if (!other) return refused();
    let channel, mine;
    try {
      const pair = await crypto.subtle.generateKey(AGREE, false, ["deriveBits"]);
      channel = await makeChannel({ crypto, key: pair.privateKey, other, nonce, side: "computer" });
      mine = base64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    } catch {
      return refused(); // not a key
    }
    const once = base64(nonce);
    const signature = await crypto.subtle.sign(SIGN, computer.sign, computerSigns({ origin, host, theirs, mine, nonce: once }));
    if (nonces.size >= MAX_NONCES) nonces.delete(nonces.keys().next().value);
    nonces.set(once, { until: now() + NONCE_MS, channel, theirs, mine });
    return reply(200, { nonce: once, key: mine, computer: computer.key, signature: base64(new Uint8Array(signature)) });
  }

  // What's in a box that was sealed for this one time. Null if it can't be opened.
  async function first({ nonce, box }) {
    const met = typeof nonce === "string" && nonces.get(nonce);
    if (!met) return null;
    nonces.delete(nonce); // whatever comes of it
    const said = await read(met.channel, box);
    return said && { ...met, nonce, said };
  }

  async function read(channel, box) {
    try {
      const said = JSON.parse(await channel.open(box));
      return said && typeof said === "object" && !Array.isArray(said) ? said : null;
    } catch {
      return null;
    }
  }

  const sealed = async (channel, body) => reply(200, { box: await channel.seal(JSON.stringify(body)) });

  async function pair({ channel, said: { code: typed, key, name } }) {
    if (!code || typeof typed !== "string") return refused();
    if (typed.toUpperCase().replace(/[^A-Z0-9]/g, "") !== code.text) {
      if (--code.left <= 0) code = null;
      return refused();
    }
    const raw = fromBase64(key, 65);
    if (!raw || typeof name !== "string" || paired.length >= MAX_PHONES) return refused();
    code = null; // before anything is awaited: one code lets in one phone
    try {
      await crypto.subtle.importKey("raw", raw, CURVE, false, ["verify"]);
    } catch {
      return refused();
    }
    // The same key again is the same phone, with the number that Remove knows.
    const before = paired.filter(one => one.key === key);
    const phone = { id: before[0]?.id ?? base64(random(16)), key, since: now(),
      name: name.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 40) || "Phone" };
    // In before it's saved, so that a removal meanwhile counts for both.
    for (const [token, visit] of visits) if (before.includes(visit.phone)) leave(token);
    paired = [...paired.filter(one => !before.includes(one)), phone];
    try {
      await store(paired);
    } catch (error) {
      paired = paired.filter(one => one !== phone);
      throw error;
    }
    return sealed(channel, { phone: phone.id });
  }

  async function open({ channel, nonce, theirs, mine, said: { phone: id, signature } }) {
    const phone = paired.find(one => one.id === id);
    const proof = fromBase64(signature, 64);
    if (!phone || !proof) return refused();
    const key = await crypto.subtle.importKey("raw", fromBase64(phone.key, 65), CURVE, false, ["verify"]);
    const right = await crypto.subtle.verify(SIGN, key, proof, phoneSigns({ origin, host, phone: id, theirs, mine, nonce }));
    if (!right || !paired.includes(phone)) return refused(); // it may have been removed meanwhile
    // One visit for each phone: a new one ends the last.
    for (const [token, visit] of visits) if (visit.phone === phone) leave(token);
    const token = base64(random(32));
    const visit = { phone, until: now() + VISIT_MS, channel, passing: Promise.resolve(),
      waiting: [], size: 0, deliver: null, end: null };
    visits.set(token, visit);
    visit.link = { send() {}, close() {} };
    try {
      visit.link = enter({ id: phone.id, name: phone.name }, line => {
        if (visit.deliver) return void pass(visit, line);
        visit.size += line.length;
        if (visit.waiting.push(line) > 1000 || visit.size > MAX_WAITING) leave(token);
        return undefined;
      }, () => leave(token));
    } catch {
      leave(token); // the agent went away meanwhile
      return refused();
    }
    return sealed(channel, { token });
  }

  /**
   * One request. `headers` have lower-case names.
   * @returns {Promise<{status: number, headers: object, body?: object, stream?: Function}>}
   *   `stream(deliver, end)` starts the answer's lines, and returns what to
   *   call when nobody is there for them any more.
   */
  async function handle({ method, path, headers, body = "" }) {
    expire();
    // A page of any other site, a program that names none, or a name that was
    // made to point here. Nor anything that came by Tailscale's Funnel, which
    // is open to the whole internet.
    if (headers.origin !== origin || headers.host !== host || body.length > MAX_BODY ||
        headers["tailscale-funnel-request"] !== undefined || (login && headers["tailscale-user-login"] !== login)) {
      return { status: 403, headers: { "Cache-Control": "no-store" }, body: { error: "refused" } };
    }
    if (method === "OPTIONS") {
      const allowed = reply(204);
      Object.assign(allowed.headers, { "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Private-Network": "true" });
      return allowed;
    }
    const token = /^Bearer ([\w-]{43})$/.exec(headers.authorization ?? "")?.[1];
    const visit = visits.get(token);
    if (method === "GET" && path === "/lines") {
      if (!visit || visit.deliver) return refused();
      return { ...reply(200), stream(deliver, end) {
        visit.deliver = deliver;
        visit.end = end;
        // First that it's still this computer, which only it can say.
        for (const line of ["{}", ...visit.waiting.splice(0)]) pass(visit, line);
        // What was on its way when a connection broke is lost, so the phone
        // comes in anew and reads it all again.
        return () => leave(token);
      } };
    }
    if (method !== "POST" || headers["content-type"] !== "application/json") return refused();
    let said;
    try {
      said = JSON.parse(body);
    } catch {
      return refused();
    }
    if (!said || typeof said !== "object" || Array.isArray(said)) return refused();
    if (path === "/hello") return hello(said);
    if (path === "/say") {
      const words = visit && await read(visit.channel, said.box);
      if (!words || visits.get(token) !== visit) return refused(); // it may have been removed meanwhile
      // The page asks for the list by itself. Anything else is the person's doing.
      if (words.method !== "skink/items") visit.until = now() + VISIT_MS;
      visit.link.send(JSON.stringify(words));
      return reply(202, {});
    }
    if (path === "/pair" || path === "/open") {
      const met = await first(said);
      if (!met) return refused();
      const answer = await (path === "/pair" ? pair(met) : open(met));
      // Sealed too, so that nobody else can tell a phone it was removed.
      if (answer.status === 403) answer.body.box = await met.channel.seal("{}");
      return answer;
    }
    return refused();
  }

  return {
    handle,
    /** A code to show, in place of any before it. */
    newCode() {
      code = { text: [...random(8)].map(byte => LETTERS[byte & 31]).join(""), until: now() + CODE_MS, left: TRIES };
      return { code: code.text.slice(0, 4) + "-" + code.text.slice(4), until: code.until };
    },
    /** Whether someone could come in: a phone that's paired, or a code on show. */
    needed() {
      expire();
      return !!code || !!paired.length;
    },
    codeOn() {
      expire();
      return !!code;
    },
    noCode() {
      code = null;
    },
    /** For Settings: who is paired, and who is here now. */
    phones() {
      expire();
      const here = new Set([...visits.values()].map(visit => visit.phone.id));
      return paired.map(({ id, name, since }) => ({ id, name, since, here: here.has(id) }));
    },
    /** Shut out at once, before it's saved. */
    async remove(id) {
      paired = paired.filter(phone => phone.id !== id);
      for (const [token, visit] of visits) if (visit.phone.id === id) leave(token);
      await store(paired);
    },
    close() {
      code = null;
      nonces.clear();
      for (const token of [...visits.keys()]) leave(token);
    },
  };
}
