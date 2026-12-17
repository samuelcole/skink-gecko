/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const {build} = await import(pathToFileURL(resolve("../node_modules/esbuild/lib/main.js")));
const local = name => fileURLToPath(new URL(name, import.meta.url));
await build({
  entryPoints: [local("otari.js")],
  outfile: process.argv[2],
  bundle: true,
  format: "esm",
  alias: {skink: resolve("src/skink"), "node:crypto": local("gecko.js"), "node:http": local("gecko.js")},
  define: {"AbortSignal.timeout": "timeoutSignal"},
  inject: [local("gecko.js")],
  plugins: [{
    name: "gecko-fetch",
    setup(build) {
      build.onLoad({filter: /otariMain\.ts$/}, ({path}) => {
        const source = readFileSync(path, "utf8");
        // Gecko hides the status of a manual redirect behind an opaque response.
        const contents = source.replace("return response.status >= 300", 'return response.type === "opaqueredirect" || response.status >= 300')
          .replaceAll("await fetch(", "await anonymousFetch(");
        if (contents === source) throw new Error("Otari fetch changed");
        return {loader: "ts", contents: contents + '\nfunction anonymousFetch(url, init) { return fetch(url, {...init, credentials:"omit"}); }'};
      });
    },
  }],
});
