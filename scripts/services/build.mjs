/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const local = name => fileURLToPath(new URL(name, import.meta.url));
const ui = local("../../ui/");
const {build} = createRequire(local("../../ui/package.json"))("esbuild");
const [, , outfile, proxyTemplate] = process.argv;

// Both windows share one service module. Only the old window's linked-site
// apps need an external template. No source or npm fallback to the renderer.
await build({
  entryPoints: [local(proxyTemplate ? "index.js" : "shared.js")],
  outfile,
  bundle: true,
  format: "esm",
  nodePaths: [join(ui, "node_modules")],
  loader: {".html": "text"},
  alias: {
    desktop: join(ui, "src"),
    skink: join(ui, "src/skink"),
    ...(proxyTemplate && {"goose-acp/templates/mcp_app_proxy.html": resolve(proxyTemplate)}),
    "@modelcontextprotocol/sdk/client/stdio.js": local("stdio.js"),
    "node:crypto": local("gecko.js"),
    "node:http": local("gecko.js"),
  },
  define: {"AbortSignal.timeout": "timeoutSignal"},
  inject: [local("gecko.js")],
  plugins: [{
    name: "gecko-fetch",
    setup(build) {
      build.onLoad({filter: /memoryHost\.ts$/}, ({path}) => {
        const source = readFileSync(path, "utf8");
        const contents = source.replace("new StdioClientTransport({", "new StdioClientTransport({ agent: options.agent,")
          .replace("import fs from 'node:fs';", "")
          .replace("import path from 'node:path';", "const path = PathUtils;")
          .replace(/const cwd = options.cwd [\s\S]+?return null;\n}/, "return null;\n}");
        return {loader: "ts", contents};
      });
      build.onLoad({filter: /otariMain\.ts$/}, ({path}) => {
        const source = readFileSync(path, "utf8");
        // Gecko hides the status of a manual redirect behind an opaque response.
        const contents = source.replace("return response.status >= 300", 'return response.type === "opaqueredirect" || response.status >= 300')
          // Keep the API that issued the key even if discovery later fails.
          .replace("      return result;", "      return result.ok ? {...result, api:endpoints.api} : result;")
          .replaceAll("fetch(", "anonymousFetch(");
        if (!contents.includes("api:endpoints.api")) throw new Error("Otari connect changed");
        if (contents === source) throw new Error("Otari fetch changed");
        return {loader: "ts", contents: contents + '\nfunction anonymousFetch(url, init) { return fetch(url, {...init, credentials:"omit"}); }'};
      });
    },
  }],
});

await build({
  stdin: {
    resolveDir: join(ui, "src"),
    contents: 'export * from "./webPaneObserve"; export { clickAlwaysAsks, asActRequest } from "./webPaneAct";',
  },
  outfile: join(dirname(outfile), "SkinkObserve.sys.mjs"),
  bundle: true,
  format: "esm",
});
