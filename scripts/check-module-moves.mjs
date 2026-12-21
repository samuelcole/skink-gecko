#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Builds the renderer and services bundles the way scripts/build-renderer.sh
// does, but with an added plugin that records every module each bundle
// actually loaded. Fails if any file listed in ui/moved-from-goose.txt was
// loaded from the pinned goose checkout rather than from this repo's
// ui/src/ — the invariant the module move (see AGENTS.md, "The React
// renderer") depends on. Before that move, every one of those files loads
// from goose/, so this fails; after it, none of them do.
//
// Usage: node scripts/check-module-moves.mjs
// (needs ./goose fetched per scripts/fetch-goose.sh, and goose/ui's
// dependencies installed per scripts/build-renderer.sh)

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
process.chdir(repoRoot);

const GOOSE_COMMIT = /GOOSE_COMMIT=(\S+)/.exec(readFileSync("goose.txt", "utf8"))[1];
let gooseHead;
try {
  gooseHead = execFileSync("git", ["-C", "goose", "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch {
  console.error("./goose is not checked out. Run scripts/fetch-goose.sh first.");
  process.exit(1);
}
if (gooseHead !== GOOSE_COMMIT) {
  console.error(`./goose is at ${gooseHead}, not the pinned ${GOOSE_COMMIT}. Run scripts/fetch-goose.sh first.`);
  process.exit(1);
}

const desktopDir = join(repoRoot, "goose/ui/desktop");
if (!existsSync(join(repoRoot, "goose/ui/node_modules"))) {
  console.error("goose/ui/node_modules is missing. Install goose/ui's dependencies first (see scripts/build-renderer.sh: `pnpm install --frozen-lockfile` under `source bin/activate-hermit`).");
  process.exit(1);
}
if (!existsSync(join(desktopDir, "src/i18n/compiled/en.json"))) {
  console.error("The renderer's i18n isn't compiled. Run `pnpm run i18n:compile` in goose/ui/desktop first (see scripts/build-renderer.sh).");
  process.exit(1);
}

const moved = readFileSync(join(repoRoot, "ui/moved-from-goose.txt"), "utf8").trim().split("\n");

// Each injector adds a listing plugin to the build it wraps, using the same
// mechanism (a plugin, or esbuild's metafile) the real build already
// supports, without changing what either build does when LIST_OUT isn't set.
function injectRenderer(text) {
  const fsAnchor = 'import { mkdtempSync, readFileSync, mkdirSync, copyFileSync, rmSync } from "node:fs";';
  const viteAnchor = 'const { build } = await import(pathToFileURL(resolve("../node_modules/vite/dist/node/index.js")));';
  if (!text.includes(fsAnchor) || !text.includes(viteAnchor)) {
    throw new Error("scripts/renderer/build.mjs no longer matches this check's anchors; update check-module-moves.mjs");
  }
  let out = text.replace(fsAnchor, fsAnchor + '\nimport { writeFileSync as __skinkWriteFileSync } from "node:fs";');
  out = out.replace(viteAnchor, `const { build: __skinkRealBuild } = await import(pathToFileURL(resolve("../node_modules/vite/dist/node/index.js")));
const build = async (opts) => {
  const out = process.env.LIST_OUT;
  const listPlugin = out ? [{
    name: "skink-list-modules",
    generateBundle(_, bundle) {
      const seen = new Set();
      for (const chunk of Object.values(bundle)) if (chunk.modules) for (const id of Object.keys(chunk.modules)) seen.add(id);
      __skinkWriteFileSync(out, [...seen].sort().join("\\n"));
    },
  }] : [];
  return __skinkRealBuild({ ...opts, plugins: [...listPlugin, ...(opts.plugins || [])] });
};`);
  return out;
}

function injectServices(text) {
  const anchor = 'const {build} = await import(pathToFileURL(resolve("../node_modules/esbuild/lib/main.js")));';
  if (!text.includes(anchor)) {
    throw new Error("scripts/services/build.mjs no longer matches this check's anchor; update check-module-moves.mjs");
  }
  return text.replace(anchor, `const { build: __skinkRealBuild } = await import(pathToFileURL(resolve("../node_modules/esbuild/lib/main.js")));
const __skinkResults = [];
const build = async (opts) => {
  const out = process.env.LIST_OUT;
  if (!out) return __skinkRealBuild(opts);
  const r = await __skinkRealBuild({ ...opts, metafile: true });
  __skinkResults.push(r);
  const { writeFileSync: __w } = await import("node:fs");
  __w(out, __skinkResults.flatMap(x => Object.keys(x.metafile.inputs)).sort().join("\\n"));
  return r;
};`);
}

function runInstrumented(dir, file, inject, buildOutArg) {
  const realPath = join(repoRoot, "scripts", dir, file);
  // Written next to the real file so its own `new URL(sibling, import.meta.url)`
  // reads (bridge.js, gecko.patch, ChatModel.tsx, index.js, gecko.js, ...) still resolve.
  const tmpPath = join(repoRoot, "scripts", dir, `.module-check-${process.pid}.mjs`);
  writeFileSync(tmpPath, inject(readFileSync(realPath, "utf8")));
  const listDir = mkdtempSync(join(tmpdir(), "skink-module-list-"));
  const listOut = join(listDir, "modules.txt");
  try {
    execFileSync(process.execPath, [tmpPath, buildOutArg], {
      cwd: desktopDir,
      env: { ...process.env, LIST_OUT: listOut },
      stdio: ["ignore", "ignore", "pipe"],
    });
    return readFileSync(listOut, "utf8").trim().split("\n").filter(Boolean);
  } catch (err) {
    process.stderr.write(`${dir}/${file} build failed:\n${err.stderr || err.message}\n`);
    throw err;
  } finally {
    rmSync(tmpPath, { force: true });
    rmSync(listDir, { recursive: true, force: true });
  }
}

const buildOutDir = mkdtempSync(join(tmpdir(), "skink-module-build-"));
let rendererList, servicesList;
try {
  rendererList = runInstrumented("renderer", "build.mjs", injectRenderer, buildOutDir);
  servicesList = runInstrumented("services", "build.mjs", injectServices, join(buildOutDir, "SkinkServices.sys.mjs"));
} finally {
  rmSync(buildOutDir, { recursive: true, force: true });
}

const gooseSrcMarker = "/goose/ui/desktop/src/";
const failures = [];
for (const [bundle, entries] of [["renderer", rendererList], ["services", servicesList]]) {
  for (const entry of entries) {
    const at = entry.indexOf(gooseSrcMarker);
    if (at < 0) continue;
    const rel = entry.slice(at + gooseSrcMarker.length).split("?")[0];
    if (moved.includes(rel)) failures.push(`${bundle}: ${rel} loaded from the goose tree (${entry})`);
  }
}

if (failures.length) {
  console.error(`${failures.length} of ${moved.length} moved file(s) still load from the goose tree instead of ui/src/:`);
  for (const f of failures) console.error("  " + f);
  process.exit(1);
}
console.log(`OK: none of the ${moved.length} moved files load from the goose tree (renderer: ${rendererList.length} modules, services: ${servicesList.length} modules).`);
