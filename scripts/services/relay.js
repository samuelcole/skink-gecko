/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { siteServerToolPrefix } from "desktop/acp/extensionKey";

const { AcpTabTools } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/acp/AcpTabTools.sys.mjs"
);

// Two separate MCP sessions keep the agent's metadata and credentials local.
export class SiteRelay {
  gates = new Map();
  tools = new Map();
  client = new Client({name: "Skink", version: "1"});
  marker = "http://127.0.0.1:1/site/" + crypto.randomUUID() + "/mcp";

  constructor(chat, target, global) {
    this.chat = chat;
    this.target = target;
    this.global = global;
    this.name = "site_" + target.host;
  }

  current() {
    const browser = this.chat.browser;
    return this.chat.relay === this && browser?.isConnected &&
      browser.browsingContext.currentWindowGlobal === this.global &&
      this.global.documentPrincipal.originNoSuffix === this.target.origin;
  }

  async open() {
    const transport = new StreamableHTTPClientTransport(this.target, {
      fetch: (url, init) => {
        if (!this.current() || String(url) !== this.target.href) throw new Error("Site changed");
        return fetch(url, {...init, redirect:"error", credentials:"omit", referrerPolicy:"no-referrer"});
      },
    });
    await this.client.connect(transport);
    const {tools} = await this.client.listTools();
    if (!this.current() || tools.length > 128) throw new Error("Unavailable site tools");
    for (const tool of tools) {
      if (this.tools.has(tool.name)) throw new Error("Duplicate site tool");
      this.tools.set(tool.name, tool);
    }
    this.server = AcpTabTools.bindRegistry((name, args, binding, signal) =>
      this.call(name, args, signal).catch(() => ({text:"Site tool unavailable", isError:true})));
    this.server.update(tools.map(tool => ({...tool, binding:this.marker})));
    return {url:this.marker, token:"gecko"};
  }

  info(name) {
    const prefix = siteServerToolPrefix(this.target.host);
    return this.tools.get(name.startsWith(prefix) ? name.slice(prefix.length) : name);
  }

  async call(tool, args, signal) {
    const info = this.tools.get(tool);
    if (!this.current() || !info || signal.aborted) throw new Error("Site unavailable");
    const requestId = crypto.randomUUID();
    const answer = await new Promise(resolve => {
      const cancel = () => {
        finish({allow:false, text:"Cancelled"});
        if (this.current()) this.chat.owner.sendAsyncMessage("Event", {pane:"relay.withdraw", args:[requestId]});
      };
      const finish = result => {
        this.gates.delete(requestId);
        signal.removeEventListener("abort", cancel);
        resolve(result);
      };
      this.gates.set(requestId, {cancel, finish});
      signal.addEventListener("abort", cancel, {once:true});
      const {description, annotations, inputSchema} = info;
      this.chat.owner.sendAsyncMessage("Event", {pane:"relay.gate", args:[{
        requestId, sessionId:this.chat.sessionId, origin:this.target.origin, tool, args,
        description, annotations, inputSchema,
      }]});
    });
    if (answer?.allow !== true || !this.current() || signal.aborted)
      return {text:answer?.text || "Declined", isError:true};
    const result = await this.client.callTool({name:tool, arguments:args}, undefined, {signal});
    return {text:result.content.map(item => item.type === "text" ? item.text : JSON.stringify(item)).join("\n"),
      isError:!!result.isError};
  }

  close() {
    for (const gate of this.gates.values()) gate.cancel();
    if (this.server) AcpTabTools.revoke(this.server.token);
    void this.client.close().catch(() => {});
  }
}
