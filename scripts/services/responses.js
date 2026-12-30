/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { clearInterval, clearTimeout, randomBytes, setInterval, setTimeout } from "./gecko.js";

const RESPONSE_IDLE_MS = 120_000;

// Model and effort come from the browser's route for this turn, never the
// request supplied by the agent. Older routes use the service default.
export function applyRoute(body, {model, effort}) {
  body.model = model;
  if (effort) body.reasoning = {effort};
}

function input({messages, tools = []}, model) {
  const items = [];
  for (const message of messages) {
    if (message.role === "tool") {
      items.push({type:"function_call_output", call_id:message.tool_call_id, output:message.content});
      continue;
    }
    if (message.content) items.push({role:message.role, content:message.content});
    for (const call of message.tool_calls || []) {
      items.push({type:"function_call", call_id:call.id, name:call.function.name, arguments:call.function.arguments});
    }
  }
  return {input:items, model, stream:true, store:false,
    tools:tools.map(t => ({...t.function, type:"function", strict:false}))};
}

const TOO_LONG = "context_length_exceeded";

// Read only a small, complete validation error. No service text crosses
// the bridge, even if it echoes a prompt or a credential.
async function inputTooLong(body) {
  if (!body) return false;
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal:true});
  let text = "", size = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return JSON.parse(text + decoder.decode())?.error?.code === TOO_LONG;
      size += value.byteLength;
      if (size > 4096) return false;
      text += decoder.decode(value, {stream:true});
    }
  } catch {
    return false;
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function stream(response, write, resetIdle, fail) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  function chunk(delta, finish_reason = null) {
    write("data: " + JSON.stringify({choices:[{delta, finish_reason}]}) + "\n\n");
  }
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) throw new Error("Incomplete ChatGPT response");
      if (value.byteLength) resetIdle();
      buffer += decoder.decode(value, {stream:true});
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5));
        if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") {
          chunk({content:event.delta});
        } else if (event.type === "response.completed") {
          const calls = event.response.output.filter(item => item.type === "function_call");
          if (calls.length) chunk({tool_calls:calls.map((call,index) => ({
            index, id:call.call_id, type:"function", function:{name:call.name, arguments:call.arguments},
          }))});
          chunk({}, calls.length ? "tool_calls" : "stop");
          write("data: [DONE]\n\n");
          return;
        } else if ((event.type === "response.failed" && event.response?.error?.code === TOO_LONG) ||
                   (event.type === "error" && event.code === TOO_LONG)) {
          return fail(400, true);
        } else if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
          throw new Error("ChatGPT did not complete this turn");
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Retry-After in whole seconds, a day at most: it's given as those or as a
 * date. 0 if it isn't there, says nothing or is over. */
export function secondsToWait(response) {
  const given = response.headers.get("retry-after")?.trim() ?? "";
  const seconds = /^\d+$/.test(given) ? Number(given) : /[a-z]/i.test(given) ? Math.ceil((Date.parse(given) - Date.now()) / 1000) : 0;
  return seconds > 0 ? Math.min(seconds, 86400) : 0;
}

// The pinned agent speaks Chat Completions and keys history by endpoint.
// Keep the port and opaque path per registration, rotate the local key every
// launch, and never give the agent a ChatGPT credential.
export function serveResponses(account, send) {
  const {HttpServer} = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
  const server = new HttpServer();
  // Each route, including the agent's default, can have a memory request
  // open while a message is being answered.
  const uses = new Map();
  const newKey = turn => {
    const key = randomBytes(32).toString("base64url");
    // Only the route: the turn itself can hold a whole page.
    uses.set("Bearer " + key, {turn:turn && {key, route:turn.route}, active:new Set()});
    return key;
  };
  const key = newKey(null);
  const own = uses.get("Bearer " + key);
  const end = use => { for (const controller of use?.active ?? []) controller.abort(); };
  let closed = false;
  const path = "/" + account.id;
  server.registerPathHandler(path + "/chat/completions", (req, res) => {
    if (closed || req.method !== "POST" || req.hasHeader("Origin") ||
        req.getHeader("Host") !== "127.0.0.1:" + port ||
        !req.hasHeader("Authorization") || !uses.has(req.getHeader("Authorization"))) {
      res.setStatusLine(req.httpVersion, 403, "Forbidden");
      return;
    }
    const use = uses.get(req.getHeader("Authorization"));
    const body = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
    body.setInputStream(req.bodyInputStream);
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(body.readByteArray(body.available()))));
    const asked = input(payload, account.model);
    const controller = new AbortController();
    use.active.add(controller);
    res.processAsync();
    res.setHeader("Content-Type", "text/event-stream", false);
    const output = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(Ci.nsIBinaryOutputStream);
    output.setOutputStream(res.bodyOutputStream);
    const write = text => output.writeByteArray(new TextEncoder().encode(text));
    // Only data from ChatGPT buys more time, never our own heartbeat.
    let idle;
    const resetIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => controller.abort(), RESPONSE_IDLE_MS);
    };
    resetIdle();
    // The agent closes its side when the person presses Stop. Only a write tells,
    // and ChatGPT can say nothing for minutes. The agent passes over this one.
    const watch = setInterval(() => {
      try {
        write(":\n\n");
      } catch {
        controller.abort();
      }
    }, 1000);
    // A heartbeat may already have committed HTTP 200. Send just the
    // refusal status and the one recognized input error in the frame.
    // And how long to wait, if ChatGPT says so. Nothing else it says.
    const fail = (status, tooLong = false, wait = 0) => {
      const frame = {error:"ChatGPT unavailable"};
      if (tooLong) frame.code = TOO_LONG;
      if (Number.isInteger(status) && status >= 400 && status < 500) frame.status = status;
      if (wait) frame.retryAfter = wait;
      write("data: " + JSON.stringify(frame) + "\n\n");
    };
    send(asked, controller.signal, use.turn).then(async response => {
      if (response.ok) return stream(response, write, resetIdle, fail);
      if (response.status === 400) return fail(400, await inputTooLong(response.body));
      response.body?.cancel().catch(() => {});
      fail(response.status, false, secondsToWait(response));
    }).catch(error => {
      // Discovery can also be rate-limited. Its other errors say nothing
      // about this account: only the token exchange can refuse renewal.
      fail(error?.status === 429 ? 429 : error?.refusalStatus, false, error?.retryAfter);
    })
      .finally(() => {
        clearTimeout(idle);
        clearInterval(watch);
        use.active.delete(controller);
        res.finish();
      }).catch(() => {});
  });
  try {
    server.start(account.port || -1);
  } catch (error) {
    if (account.port) throw new DOMException("Cannot reopen listener", "ChatGPTPortBusy");
    throw error;
  }
  const port = server.identity.primaryPort;
  return {
    port, label: account.label, modelName: account.modelName,
    gateway:{api:"http://127.0.0.1:" + port + path, model:account.model, key, account:account.id},
    // For one turn, with the model of its route. Its key tells what is asked
    // for it from what is asked for another. Memory can ask about its message
    // later, so the key lasts until revoke() or close(), not the turn's end.
    forTurn(turn) {
      return {api:"http://127.0.0.1:" + port + path, model:turn.route.model, key:newKey(turn), account:account.id};
    },
    // Signed out. The agent may still run, on another provider, and the same
    // account can sign in again, with new keys.
    revoke() {
      for (const use of uses.values()) end(use);
      for (const [key, use] of uses) if (use !== own) uses.delete(key);
    },
    cancel() { end(own); },
    close() {
      closed = true;
      for (const use of uses.values()) end(use);
      server.stop(() => {});
    },
  };
}
