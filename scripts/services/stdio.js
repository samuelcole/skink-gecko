/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The pinned host still validates map, episode and site-tool requests.
// Its transport ends at the privileged actor. Only the agent starts MCP.
export class StdioClientTransport {
  constructor({agent}) { this.agent = agent; }
  async start() { this.tools = await this.agent({action:"connect"}); }
  async close() { this.onclose?.(); }
  async send({method, id, params}) {
    if (id === undefined) return;
    let result;
    if (method === "initialize") {
      result = {protocolVersion:params.protocolVersion, capabilities:{tools:{}},
        serverInfo:{name:"skink-agent", version:"0.2.0"}};
    } else if (method === "tools/list") {
      result = this.tools;
    } else if (method === "tools/call") {
      const {name, arguments:args, _meta} = params;
      const structuredContent = await this.agent({action:"call", name, arguments:args, _meta});
      result = {content:[], structuredContent};
    } else {
      throw new Error("Unknown memory request");
    }
    this.onmessage?.({jsonrpc:"2.0", id, result});
  }
}
