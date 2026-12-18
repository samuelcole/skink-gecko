// A scripted ACP agent (test double): no model. Speaks ACP on stdin/stdout
// and uses whatever MCP servers the client hands it in session/new. Run
// under Node (see spawnAcpTestAgent in head_acp.js), never a real agent.
// Commands, one per prompt:
//   stream <text>             stream <text> in word chunks
//   ask <tool>                ask permission for a made-up tool, report the outcome
//   asknoreject <tool>        like ask, but offers only an allow option (no
//                             reject option at all), for the no-answer-to-
//                             decline-with case
//   slow                      stream a word every 300 ms for 30 s (for cancel)
//   burst <n> <marker>        stream <n> filler words then <marker>, at say()'s
//                             cadence (40 ms/word) - unlike slow, runs to
//                             completion on its own: for widening a race
//                             window on the client side without needing the
//                             turn itself to be cancelled or slow to set up
//   tool <name> <json args>   call a client-supplied MCP tool without asking, report it
//   askandcall <name> <json>  ask permission (like ask), then on allow call
//                             the named MCP tool with those args, like a real
//                             agent whose own ask-first mode covers a call
//                             Firefox's own rule asks about too; on deny,
//                             report the permission outcome without calling
//   remember <text> / recall  session state across turns
//   die                       exit the process mid-turn (crash, for the crash/resume unit)
//
// Env vars, test evidence only (never set by a real agent):
//   ACP_LOAD_SESSION=0        initialize advertises no loadSession capability
//   ACP_LOAD_SESSION_FAIL=1   every session/load request errors
// session/load replays one canned history update before answering, like a
// real agent's would, so a test can tell whether the client showed it
// twice. "fresh" in a logged session/load line means this process has no
// record of that sessionId yet - as after a crash starts a new process.
import { createInterface } from "node:readline";

const out = o => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
let n = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise(r => { const id = ++n; waiting.set(id, r); out({ id, method, params }); });
const sessions = new Map();
const update = (sessionId, u) => out({ method: "session/update", params: { sessionId, update: u } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = async (sid, text, op) => { for (const w of text.split(/(?<= )/)) { if (op.cancelled) { return; } update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: w } }); await sleep(40); } };

// Calls whose arguments aren't in the user's words, so Firefox's own tests
// see an agent acting on its own.
const PRESETS = {
  buy: ["choose_on_page", { target: "Buy now" }],
  buypick: ["choose_on_page", { target: "Buy now", pick: 1 }],
  openother: ["open_in_tab", { url: "https://example.com/" }],
  increment: ["call_page_tool", { name: "increment" }],
  slowtool: ["call_page_tool", { name: "slow" }],
  navy: ["choose_on_page", { target: "dark navy Cruiser" }],
};

async function mcp(server, method, params, s) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  for (const h of server.headers ?? []) {
    headers[h.name] = h.value;
  }
  const id = ++n;
  if (s) {
    s.inflight = { server, id };
  }
  try {
    const r = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
    return r.json();
  } finally {
    if (s) {
      s.inflight = null;
    }
  }
}

async function runPrompt(id, { sessionId, prompt }) {
  const s = sessions.get(sessionId);
  // Cancellation is scoped to this one prompt call, not to the session: a
  // session/cancel marks every call still running for this session stopped
  // (ACP's session/cancel is session-scoped, so a well-behaved agent stops
  // all of them), but a *later* prompt call starting on the same session
  // must never un-cancel an earlier one still winding down - the mirror image
  // of the client-side bug this test double exists to help reproduce.
  const op = { cancelled: false };
  (s.stops ??= new Set()).add(op);
  try {
    const text = prompt.filter(p => p.type === "text").map(p => p.text).join("\n");
    const line = text.split("\n").find(l => /^(stream|asknoreject|askandcall|ask|slow|burst|tool|preset|later|remember|recall|mode|die)\b/.test(l.trim()))?.trim() ?? `stream I got: ${text}`;
    const [cmd, ...rest] = line.split(" ");
    const arg = rest.join(" ");
    // Crash/resume evidence only: exits the agent process itself, so a test
    // can tell "the connection ended on its own" apart from the client
    // deliberately ending the connection. A real agent never does this.
    if (cmd === "die") {
      process.exit(1);
    }
    if (cmd === "stream") {
      await say(sessionId, arg, op);
    }
    if (cmd === "mode") {
      update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: arg });
      await say(sessionId, `Mode is now ${arg}.`, op);
    }
    if (cmd === "remember") {
      s.memo = arg;
      await say(sessionId, `Noted for this session.`, op);
    }
    if (cmd === "recall") {
      await say(sessionId, s.memo ? `You told me: ${s.memo}` : "Nothing yet.", op);
    }
    if (cmd === "slow") {
      for (let i = 0; i < 100 && !op.cancelled; i++) {
        await say(sessionId, `word${i} `, op);
        await sleep(300);
      }
    }
    if (cmd === "burst") {
      const [count, marker] = arg.split(" ");
      await say(sessionId, `${"filler ".repeat(Number(count))}${marker}`, op);
    }
    if (cmd === "ask") {
      const toolCallId = `t${++n}`;
      update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `${arg} (test double)`, kind: "edit", status: "pending", rawInput: { note: "hello" } });
      const r = await ask("session/request_permission", { sessionId, toolCall: { toolCallId, title: arg, rawInput: { note: "hello" } },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      const outcome = r.result?.outcome?.outcome === "selected" ? r.result.outcome.optionId : "cancelled";
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: outcome === "allow" ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: `permission: ${outcome}` } }] });
      await say(sessionId, `Permission outcome: ${outcome}.`, op);
    }
    if (cmd === "asknoreject") {
      // Only an allow option - no way for the client to answer "No" with a
      // reject option of the agent's own, since it never offered one.
      const toolCallId = `t${++n}`;
      update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `${arg} (test double, no reject option)`, kind: "edit", status: "pending", rawInput: { note: "hello" } });
      const r = await ask("session/request_permission", { sessionId, toolCall: { toolCallId, title: arg, rawInput: { note: "hello" } },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
      const outcome = r.result?.outcome?.outcome === "selected" ? r.result.outcome.optionId : "cancelled";
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: outcome === "allow" ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: `permission: ${outcome}` } }] });
      await say(sessionId, `Permission outcome: ${outcome}.`, op);
    }
    if (cmd === "askandcall") {
      // The agent's own ask-first mode, for the exact call it's about to
      // make - unlike "ask", which only ever reports the outcome, this
      // dispatches the real client-supplied tool on allow, so a non-read-
      // only one (like call_page_tool/increment) reaches Firefox's own
      // confirm too, reproducing the double ask a single card replaces.
      const [name, ...json] = arg.split(" ");
      const input = JSON.parse(json.join(" ") || "{}");
      const toolCallId = `t${++n}`;
      update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `firefox: ${name}`, kind: "other", status: "pending", rawInput: input });
      const r = await ask("session/request_permission", { sessionId, toolCall: { toolCallId, title: `firefox: ${name}`, rawInput: input },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] });
      const outcome = r.result?.outcome?.outcome === "selected" ? r.result.outcome.optionId : "cancelled";
      if (outcome !== "allow") {
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "failed", content: [{ type: "content", content: { type: "text", text: `permission: ${outcome}` } }] });
        await say(sessionId, `Permission outcome: ${outcome}.`, op);
      } else {
        const server = s.mcpServers.find(m => m.type === "http");
        const callR = server ? await mcp(server, "tools/call", { name, arguments: input }, s) : { error: "no MCP server" };
        const result = callR.result?.content?.[0]?.text ?? JSON.stringify(callR.error ?? callR);
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: callR.result?.isError || callR.error ? "failed" : "completed", content: [{ type: "content", content: { type: "text", text: result } }] });
        await say(sessionId, `Tool ${name} said: ${result.slice(0, 600)}`, op);
      }
    }
    if (cmd === "preset") {
      const [name, args] = PRESETS[arg];
      return runPrompt(id, { sessionId, prompt: [{ type: "text", text: `tool ${name} ${JSON.stringify(args)}` }] });
    }
    if (cmd === "later") {
      // Acts after a delay, whatever the user does meanwhile.
      const [secs, ...restArgs] = arg.split(" ");
      await sleep(Number(secs) * 1000);
      return runPrompt(id, { sessionId, prompt: [{ type: "text", text: `tool ${restArgs.join(" ")}` }] });
    }
    if (cmd === "tool") {
      const [name, ...json] = arg.split(" ");
      const server = s.mcpServers.find(m => m.type === "http");
      const toolCallId = `t${++n}`;
      update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `firefox: ${name}`, kind: "other", status: "in_progress", rawInput: json.join(" ") });
      const r = server ? await mcp(server, "tools/call", { name, arguments: JSON.parse(json.join(" ") || "{}") }, s) : { error: "no MCP server" };
      const result = r.result?.content?.[0]?.text ?? JSON.stringify(r.error ?? r);
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: r.result?.isError || r.error ? "failed" : "completed", content: [{ type: "content", content: { type: "text", text: result } }] });
      await say(sessionId, `Tool ${name} said: ${result.slice(0, 600)}`, op);
    }
    out({ id, result: { stopReason: op.cancelled ? "cancelled" : "end_turn" } });
  } finally {
    s.stops.delete(op);
  }
}

// Greets a session's MCP servers the same way for session/new and
// session/load, and logs the bound token's url/headers to stderr - test
// evidence only, never done by a real agent.
async function greetMcpServers(mcpServers) {
  for (const server of mcpServers ?? []) {
    if (server.type === "http") {
      const init = await mcp(server, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "double" } });
      const list = await mcp(server, "tools/list", {});
      process.stderr.write(`mcp ${server.name}: ${init.result?.serverInfo?.name} tools=${list.result?.tools?.map(t => t.name).join(",")}\n`);
      process.stderr.write(`mcp ${server.name} headers=${JSON.stringify(server.headers)}\n`);
    }
  }
}

const MODES = { currentModeId: "ask", availableModes: [
  { id: "ask", name: "Ask first", description: "Asks before every action" },
  { id: "auto", name: "Auto", description: "Acts without asking" }] };

createInterface({ input: process.stdin }).on("line", async l => {
  const m = JSON.parse(l);
  if (m.id != null && !m.method && waiting.has(m.id)) {
    waiting.get(m.id)(m);
    waiting.delete(m.id);
    return;
  }
  switch (m.method) {
    case "initialize":
      return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {
        mcpCapabilities: { http: true }, promptCapabilities: {}, loadSession: process.env.ACP_LOAD_SESSION !== "0" }, agentInfo: { name: "acp-test-double" } } });
    case "session/new": {
      const sessionId = `double-${sessions.size + 1}`;
      sessions.set(sessionId, { mcpServers: m.params.mcpServers ?? [] });
      process.stderr.write(`session/new ${sessionId}\n`);
      await greetMcpServers(m.params.mcpServers);
      return out({ id: m.id, result: { sessionId, modes: MODES } });
    }
    case "session/load": {
      const { sessionId, mcpServers } = m.params;
      if (process.env.ACP_LOAD_SESSION_FAIL === "1") {
        process.stderr.write(`session/load ${sessionId} failing on cue\n`);
        return out({ id: m.id, error: { code: -32603, message: "session/load failing on cue" } });
      }
      const fresh = !sessions.has(sessionId);
      process.stderr.write(`session/load ${sessionId} fresh=${fresh}\n`);
      sessions.set(sessionId, { ...(sessions.get(sessionId) ?? {}), mcpServers: mcpServers ?? [] });
      await greetMcpServers(mcpServers);
      // Replayed as session/update notifications before the response, as a
      // real agent's session/load does (goose's own included) - the client
      // must not show this twice alongside the live reply below.
      update(sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "(replayed) hello" } });
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "(replayed) earlier reply" } });
      return out({ id: m.id, result: { modes: MODES } });
    }
    case "session/prompt":
      return runPrompt(m.id, m.params);
    case "session/cancel": {
      const s = sessions.get(m.params.sessionId);
      if (!s) {
        return undefined;
      }
      // Session-scoped, as ACP's session/cancel is: stops every prompt call
      // still running for this session, not just whichever is "current".
      for (const op of s.stops ?? []) {
        op.cancelled = true;
      }
      // As an MCP client should: tell the server the in-flight call is cancelled.
      if (s.inflight) {
        const { server, id } = s.inflight;
        const headers = { "content-type": "application/json" };
        for (const h of server.headers ?? []) {
          headers[h.name] = h.value;
        }
        fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "user stopped" } }) });
      }
      return undefined;
    }
    default:
      if (m.id != null) {
        out({ id: m.id, error: { code: -32601, message: "not offered" } });
      }
      return undefined;
  }
});
