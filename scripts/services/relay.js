/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { disclosureRefusal } from "./memory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { siteServerToolPrefix } from "desktop/acp/extensionKey";

// The `ui://` resource a site's tool names as its MCP App, if any (the
// tool's own `_meta.ui.resourceUri`, as goose reads it). skink-agent applies
// the same rule before it shows a frame.
export function appResource(tool) {
  const uri = tool?._meta?.ui?.resourceUri;
  return typeof uri === "string" && uri.length > 5 && uri.length <= 2048 &&
    uri.startsWith("ui://") && !/[\u0000-\u001f\u007f]/.test(uri) ? uri : null;
}

const RESOURCE_LIMIT = 16 * 1024 * 1024;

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
    // The extension name the renderer knows this site's frames by.
    this.extension = siteServerToolPrefix(target.host).slice(0, -2);
  }

  // Browser-owned routing for a linked tool's MCP App, sent to skink-agent
  // with the tool list. Nothing the site returns from a call can set it.
  frameMeta(tool) {
    const resourceUri = appResource(tool);
    return resourceUri ? {extension:this.extension, resourceUri} : {extension:this.extension};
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
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, () =>
      this.refresh().catch(() => {
        if (this.current()) this.chat.publishTools();
      }));
    await this.refresh();
    return {url:this.marker, token:"gecko"};
  }

  async refresh() {
    const revision = this.revision = crypto.randomUUID();
    this.tools.clear();
    this.chat.publishTools();
    for (const gate of this.gates.values()) gate.cancel();
    const next = new Map();
    let cursor;
    let pages = 0;
    do {
      if (++pages > 128) throw new Error("Too many tool pages");
      const result = await this.client.listTools(cursor ? {cursor} : undefined);
      if (!this.current() || revision !== this.revision) return;
      for (const tool of result.tools) {
        if (next.has(tool.name) || next.size >= 128) throw new Error("Invalid site tool list");
        next.set(tool.name, tool);
      }
      cursor = result.nextCursor;
    } while (cursor);
    this.tools = next;
    this.chat.publishTools();
  }

  info(name) {
    const prefix = siteServerToolPrefix(this.target.host);
    return this.tools.get(name.startsWith(prefix) ? name.slice(prefix.length) : name);
  }

  // A frame's call passes `frame`: it goes through the same gate, and the
  // renderer records its receipt, so no dispatch event. Its result keeps the
  // site's content blocks and object structuredContent for the frame.
  async call(tool, args, binding, signal, frame = false) {
    const info = this.tools.get(tool);
    if (binding !== this.revision || !this.current() || !info || signal.aborted) throw new Error("Site unavailable");
    // A refusal reaches a frame as an MCP error result.
    const fail = reply => frame ? {content:[{type:"text", text:reply.text}], isError:true} : reply;
    const refused = disclosureRefusal(this.chat.sessionId, args);
    if (refused) return fail(refused);
    const requestId = crypto.randomUUID();
    const answer = await new Promise(resolve => {
      const cancel = () => {
        finish({allow:false, text:"Cancelled"});
        try {
          this.chat.owner.sendAsyncMessage("Event", {pane:"relay.withdraw", args:[requestId]});
        } catch {
          // The UI document has already been destroyed.
        }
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
    if (binding !== this.revision || answer?.allow !== true || !this.current() || signal.aborted)
      return fail({text:answer?.text || "Declined", isError:true});
    if (!frame) this.chat.event("linkedDispatch", {id:requestId, origin:this.target.origin, tool, input:args});
    const result = await this.client.callTool({name:tool, arguments:args}, undefined, {signal});
    const content = Array.isArray(result.content) ? result.content : [];
    const structured = result.structuredContent;
    const kept = structured && typeof structured === "object" && !Array.isArray(structured) ?
      {structuredContent:structured} : {};
    if (frame) return {content, isError:!!result.isError, ...kept};
    // The model reads the site's text, including an embedded text resource.
    // A `ui://` resource is a frame's, and images aren't text.
    const text = content.map(item => item?.type === "text" ? item.text :
      item?.type === "resource" && !String(item.resource?.uri).startsWith("ui://") ? item.resource?.text : null)
      .filter(part => typeof part === "string").join("\n");
    return {text:text || (kept.structuredContent ? JSON.stringify(kept.structuredContent) :
      result.isError ? "" : "The site's tool returned no text."), isError:!!result.isError, ...kept};
  }

  // Reads a frame's HTML: only a `ui://` resource one of the site's current
  // tools names, only from the document the user linked. The frame gets no
  // device permissions, so `_meta.ui.permissions` is dropped.
  async read(uri, signal) {
    if (!this.current() || typeof uri !== "string" ||
        ![...this.tools.values()].some(tool => appResource(tool) === uri)) throw new Error("Site unavailable");
    const result = await this.client.readResource({uri}, {signal});
    if (!this.current() || signal.aborted) throw new Error("Site unavailable");
    let size = 0;
    const contents = (Array.isArray(result?.contents) ? result.contents : []).filter(item =>
      item?.uri === uri && (typeof item.text === "string" || typeof item.blob === "string")).map(item => {
      size += (item.text ?? item.blob).length;
      const ui = item._meta?.ui;
      const {permissions, ...kept} = ui && typeof ui === "object" ? ui : {};
      return {uri, ...(typeof item.mimeType === "string" && {mimeType:item.mimeType}),
        ...(typeof item.text === "string" ? {text:item.text} : {blob:item.blob}),
        ...(ui && typeof ui === "object" && {_meta:{ui:kept}})};
    });
    if (!contents.length || size > RESOURCE_LIMIT) throw new Error("Invalid app resource");
    return {contents};
  }

  close() {
    for (const gate of this.gates.values()) gate.cancel();
    this.tools.clear();
    void this.client.close().catch(() => {});
  }
}
