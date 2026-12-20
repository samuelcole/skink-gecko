/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const {build} = await import(pathToFileURL(resolve("../node_modules/esbuild/lib/main.js")));
const local = name => fileURLToPath(new URL(name, import.meta.url));
await build({
  entryPoints: [local("index.js")],
  outfile: process.argv[2],
  bundle: true,
  format: "esm",
  nodePaths: [resolve("../node_modules")],
  loader: {".html": "text"},
  alias: {desktop: resolve("src"), "goose-acp": resolve("../../crates/goose/src/acp"), "@modelcontextprotocol/sdk/client/stdio.js": local("stdio.js"), skink: resolve("src/skink"), "node:crypto": local("gecko.js"), "node:http": local("gecko.js")},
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
    resolveDir: resolve("src"),
    contents: 'export * from "./webPaneObserve"; export { clickAlwaysAsks, asActRequest } from "./webPaneAct";',
  },
  outfile: fileURLToPath(new URL("SkinkObserve.sys.mjs", pathToFileURL(resolve(process.argv[2])))),
  bundle: true,
  format: "esm",
});
