/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const {build} = await import(pathToFileURL(resolve("../node_modules/esbuild/lib/main.js")));
const local = name => fileURLToPath(new URL(name, import.meta.url));

// Skink writes its own files in this repo's ui/src/ now, not in the pinned
// goose fork: ui/src/ is an overlay on goose's own src/, keyed by existence,
// not by a fixed list, so a new file placed there needs no bookkeeping
// elsewhere. A relative or "skink/"/"desktop/"-aliased import resolves
// against the real ui/src/ first; only a miss there falls back to the
// goose tree (which still has every file goose itself added, since that
// tree is never edited). A bare import from an overlay file is resolved as
// if that file still sat at its old place in the goose tree, so it finds
// goose/ui/node_modules by walking up from there. Any resolution that
// still lands under goose's src/ is redirected to the ui/src/ copy
// whenever one exists there. (esbuild's own `build.resolve()` re-enters
// this same onResolve hook, so this stays on plain filesystem lookups.)
const repoUiSrc = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const gooseSrc = resolve("src"); // cwd is goose/ui/desktop during the build.
function relFromDir(baseDir, absPath) {
  const rel = relative(baseDir, absPath);
  return rel.startsWith("..") ? null : rel;
}
const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".json"];
function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}
function probe(basePath) {
  if (isFile(basePath)) return basePath;
  for (const ext of RESOLVE_EXTS) if (isFile(basePath + ext)) return basePath + ext;
  for (const ext of RESOLVE_EXTS) {
    const index = join(basePath, "index" + ext);
    if (isFile(index)) return index;
  }
  return null;
}
function redirectIfOverlaid(resolved) {
  const rel = relFromDir(gooseSrc, resolved);
  if (rel === null) return resolved;
  const overlay = join(repoUiSrc, rel);
  return isFile(overlay) ? overlay : resolved;
}
const skinkMove = {
  name: "skink-move",
  setup(build) {
    // Only specifiers that could reach the goose src/ tree: relative
    // imports and the two aliases esbuild's own `alias` option maps there.
    build.onResolve({ filter: /^(\.|skink\/|desktop\/)/ }, (args) => {
      let resolved = null;
      if (args.path.startsWith(".")) {
        // The overlay wins when the sibling exists there for real.
        resolved = probe(resolve(args.resolveDir, args.path));
        if (!resolved) {
          const importerDirRel = relFromDir(repoUiSrc, args.resolveDir);
          if (importerDirRel !== null) resolved = probe(resolve(join(gooseSrc, importerDirRel), args.path));
        }
      } else if (args.path.startsWith("skink/")) {
        resolved = probe(join(gooseSrc, "skink", args.path.slice("skink/".length)));
      } else {
        resolved = probe(join(gooseSrc, args.path.slice("desktop/".length)));
      }
      if (!resolved) throw new Error("Could not resolve " + args.path + " from " + (args.importer || args.resolveDir));
      return { path: redirectIfOverlaid(resolved) };
    });
  },
};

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
  plugins: [skinkMove, {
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
  plugins: [skinkMove],
});
