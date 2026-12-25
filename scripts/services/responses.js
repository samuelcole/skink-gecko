/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { randomBytes } from "./gecko.js";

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

async function stream(response, write) {
  if (!response.ok) throw new Error("ChatGPT request failed");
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
        } else if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
          throw new Error("ChatGPT did not complete this turn");
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// The pinned agent speaks Chat Completions and keys history by endpoint.
// Keep the port and opaque path per registration, rotate the local key every
// launch, and never give the agent a ChatGPT credential.
export function serveResponses(account, send) {
  const {HttpServer} = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
  const server = new HttpServer();
  // What each key is for: its route and its open requests. The first is the
  // agent's own, for any turn, one at a time, so it has no route here and a new
  // request ends the one before. A turn among several can have more than one:
  // its words may be judged for memory while it answers.
  const uses = new Map();
  const newKey = route => {
    const key = randomBytes(32).toString("base64url");
    uses.set("Bearer " + key, {route, active:new Set()});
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
    const controller = new AbortController();
    if (use === own) end(own);
    use.active.add(controller);
    res.processAsync();
    res.setHeader("Content-Type", "text/event-stream", false);
    const output = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(Ci.nsIBinaryOutputStream);
    output.setOutputStream(res.bodyOutputStream);
    const write = text => output.writeByteArray(new TextEncoder().encode(text));
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
    send(input(payload, account.model), signal, use.route).then(response => stream(response, write))
      .catch(() => write('data: {"error":"ChatGPT unavailable"}\n\n'))
      .finally(() => {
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
    gateway:{api:"http://127.0.0.1:" + port + path, model:account.model, key},
    // For one turn among several, with its own model, until it's closed.
    forTurn(route) {
      const key = newKey(route);
      return {
        gateway:{api:"http://127.0.0.1:" + port + path, model:route.model, key},
        close() {
          end(uses.get("Bearer " + key));
          uses.delete("Bearer " + key);
        },
      };
    },
    cancel() { end(own); },
    close() {
      closed = true;
      for (const use of uses.values()) end(use);
      server.stop(() => {});
    },
  };
}
