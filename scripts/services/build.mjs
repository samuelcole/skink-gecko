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
// tree is never edited), and vice versa: a goose file's relative import
// that goose never had falls back to the ui/src/ mirror of its own
// directory. An ordinary bare import (anything not relative and not one
// of those two aliases) never reaches this plugin at all; it's left to
// esbuild's own resolver and found via the `nodePaths` option below, the
// same for an overlay file as for a goose one: that option lists both
// goose/ui/desktop/node_modules (where a pnpm workspace package such as
// @aaif/goose-acp-client is only a symlink, closer, so listed first) and
// goose/ui/node_modules (the hoisted store). Any resolution that lands
// under goose's src/ is redirected to the ui/src/ copy whenever one exists
// there, even for a relative import from outside both trees (one of this
// repo's own scripts/services/*.js files, say) reaching straight into
// goose's src/. (esbuild's own `build.resolve()` re-enters this same
// onResolve hook, so this stays on plain filesystem lookups. probe()
// below doesn't read a package.json "main"/"exports" field, and doesn't
// resolve a "./x.js" specifier to an "x.ts" file the way the TypeScript
// compiler's own bundler resolution would: neither case arises among the
// relative and aliased specifiers this plugin actually handles.)
const repoUiSrc = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const gooseSrc = resolve("src"); // cwd is goose/ui/desktop during the build.
function relFromDir(baseDir, absPath) {
  const rel = relative(baseDir, absPath);
  return rel.startsWith("..") ? null : rel;
}
// esbuild's own default resolveExtensions list and order.
const RESOLVE_EXTS = [".tsx", ".ts", ".jsx", ".js", ".css", ".json"];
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
    // This filter also catches a package's own relative imports among its
    // files inside node_modules (zod's locale files, for one): leave those
    // untouched (return undefined, so esbuild's own resolver runs instead),
    // since a manual filesystem probe here doesn't preserve what that
    // resolver derives from the package's package.json, such as
    // "sideEffects", and losing it defeats tree-shaking.
    build.onResolve({ filter: /^(\.|skink\/|desktop\/)/ }, (args) => {
      let resolved = null;
      if (args.path.startsWith(".")) {
        const underUiSrc = relFromDir(repoUiSrc, args.resolveDir) !== null;
        const underGoose = relFromDir(gooseSrc, args.resolveDir) !== null;
        if (!underUiSrc && !underGoose) {
          // An importer outside both trees (one of this repo's own
          // scripts/services/*.js files, say) reaching relatively into
          // goose's src/: redirect only if the plain resolution actually
          // lands there and an overlay copy exists there too; otherwise
          // defer (undefined) in both cases, so a package's own internal
          // relative imports (zod's locale files, say) stay untouched,
          // same as ever, and so does a goose file with no overlay.
          const plain = probe(resolve(args.resolveDir, args.path));
          if (!plain || relFromDir(gooseSrc, plain) === null) return undefined;
          const redirected = redirectIfOverlaid(plain);
          return redirected === plain ? undefined : { path: redirected };
        }
        // The overlay wins when the sibling exists there for real.
        resolved = probe(resolve(args.resolveDir, args.path));
        if (!resolved) {
          // A miss: try the same relative path from the importer's mirror
          // in the other tree, since each may lack a file the other has
          // (a new overlay-only file imported by a goose file patched by
          // gecko.patch, or the reverse, an overlay file's goose sibling).
          const mirrorDirRel = underUiSrc ? relFromDir(repoUiSrc, args.resolveDir) : relFromDir(gooseSrc, args.resolveDir);
          const mirrorDir = underUiSrc ? join(gooseSrc, mirrorDirRel) : join(repoUiSrc, mirrorDirRel);
          resolved = probe(resolve(mirrorDir, args.path));
        }
      } else if (args.path.startsWith("skink/")) {
        const rel = join("skink", args.path.slice("skink/".length));
        resolved = probe(join(repoUiSrc, rel)) || probe(join(gooseSrc, rel));
      } else {
        const rel = args.path.slice("desktop/".length);
        resolved = probe(join(repoUiSrc, rel)) || probe(join(gooseSrc, rel));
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
  nodePaths: [resolve("node_modules"), resolve("../node_modules")],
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
          // The key is still on its way. Closing the page in Skink would cancel.
          .replace("You can close this tab and go back to Skink.", "Return to Skink to finish signing in.")
          // Keep the API that issued the key even if discovery later fails.
          .replace("      return result;", "      return result.ok ? {...result, api:endpoints.api} : result;")
          .replaceAll("fetch(", "anonymousFetch(");
        if (!contents.includes("Return to Skink to finish signing in.")) throw new Error("Otari callback changed");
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
