#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Checks the invariant ui/src/ depends on: it's an overlay on the pinned
// goose checkout's src/, so any file placed there (not just the files
// moved out of the fork so far) is used in preference to a same-named
// goose file, and its own imports still resolve (a sibling goose file, a
// sibling overlay file, or a bare package via goose/ui/node_modules).
//
// 1. Builds the renderer and services bundles the way
//    scripts/build-renderer.sh does, but with an added plugin that
//    records every module each bundle actually loaded, and fails if any
//    file that exists under ui/src/ was loaded from the goose checkout
//    instead. Before the module move this unit made (see AGENTS.md, "The
//    React renderer"), every one of ui/src/'s files loaded from goose/, so
//    this failed; after it, none of them do.
// 2. Writes a scratch fixture file directly under ui/src/ (never committed,
//    always removed) that imports a goose module, an overlay module and a
//    bare package, and makes an existing overlay file import it, then
//    builds both bundles again (unmodified, no listing plugin) and checks
//    they still succeed. This is what (1) alone can't catch: a *new* file
//    under ui/src/ that has no pre-existing goose counterpart to redirect
//    from.
//
// Usage: node scripts/check-module-moves.mjs
// (needs ./goose fetched per scripts/fetch-goose.sh, and goose/ui's
// dependencies installed per scripts/build-renderer.sh)

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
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

function listFilesUnder(dir) {
  const root = join(repoRoot, dir);
  const out = [];
  (function walk(d) {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else out.push(relative(root, p));
    }
  })(root);
  return out;
}

// Each injector adds a listing plugin to the build it wraps, using the same
// mechanism (a plugin, or esbuild's metafile) the real build already
// supports, without changing what either build does when LIST_OUT isn't set.
function injectRenderer(text) {
  const fsAnchor = 'import { mkdtempSync, readFileSync, mkdirSync, copyFileSync, rmSync, statSync } from "node:fs";';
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

function runScript(dir, file, transformSource, args, env) {
  const realPath = join(repoRoot, "scripts", dir, file);
  // Written next to the real file so its own `new URL(sibling, import.meta.url)`
  // reads (bridge.js, gecko.patch, ChatModel.tsx, index.js, gecko.js, ...) still resolve.
  const tmpPath = join(repoRoot, "scripts", dir, `.module-check-${process.pid}.mjs`);
  const source = readFileSync(realPath, "utf8");
  writeFileSync(tmpPath, transformSource ? transformSource(source) : source);
  try {
    execFileSync(process.execPath, [tmpPath, ...args], {
      cwd: desktopDir,
      env: { ...process.env, ...env },
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (err) {
    process.stderr.write(`${dir}/${file} build failed:\n${err.stderr || err.message}\n`);
    throw err;
  } finally {
    rmSync(tmpPath, { force: true });
  }
}

function runInstrumented(dir, file, inject, buildOutArg) {
  const listDir = mkdtempSync(join(tmpdir(), "skink-module-list-"));
  const listOut = join(listDir, "modules.txt");
  try {
    runScript(dir, file, inject, [buildOutArg], { LIST_OUT: listOut });
    return readFileSync(listOut, "utf8").trim().split("\n").filter(Boolean);
  } finally {
    rmSync(listDir, { recursive: true, force: true });
  }
}

// --- Check 1: every existing ui/src/ file loads from there, not goose/. ---

const buildOutDir = mkdtempSync(join(tmpdir(), "skink-module-build-"));
let rendererList, servicesList;
try {
  rendererList = runInstrumented("renderer", "build.mjs", injectRenderer, buildOutDir);
  servicesList = runInstrumented("services", "build.mjs", injectServices, join(buildOutDir, "SkinkServices.sys.mjs"));
} finally {
  rmSync(buildOutDir, { recursive: true, force: true });
}

const uiSrcFiles = listFilesUnder("ui/src");
const gooseSrcMarker = "/goose/ui/desktop/src/";
const failures = [];
for (const [bundle, entries] of [["renderer", rendererList], ["services", servicesList]]) {
  for (const entry of entries) {
    const at = entry.indexOf(gooseSrcMarker);
    if (at < 0) continue;
    const rel = entry.slice(at + gooseSrcMarker.length).split("?")[0];
    if (uiSrcFiles.includes(rel)) failures.push(`${bundle}: ${rel} loaded from the goose tree instead of ui/src/ (${entry})`);
  }
}
if (failures.length) {
  console.error(`${failures.length} of ${uiSrcFiles.length} ui/src/ file(s) still load from the goose tree instead of ui/src/:`);
  for (const f of failures) console.error("  " + f);
  process.exit(1);
}
console.log(`OK: none of the ${uiSrcFiles.length} ui/src/ files load from the goose tree (renderer: ${rendererList.length} modules, services: ${servicesList.length} modules).`);

// --- Check 2: a brand-new ui/src/ file (no goose counterpart to redirect
// from) that imports a goose module, an overlay module and a bare package,
// and is imported by an existing overlay file, still builds. ---

// skink/memory/types.ts is reachable from both the renderer and the
// services bundle, so this exercises the overlay in both bundlers.
const hostFile = join(repoRoot, "ui/src/skink/memory/types.ts");
const fixtureFile = join(repoRoot, "ui/src/skink/memory/__skinkOverlayCheckFixture__.ts");
if (!existsSync(hostFile)) {
  console.error(`${hostFile} is missing; update the fixture's host file in check-module-moves.mjs.`);
  process.exit(1);
}
const originalHost = readFileSync(hostFile, "utf8");
writeFileSync(fixtureFile, `// Scratch fixture written and removed by scripts/check-module-moves.mjs. Never committed.
import "../../acp/acpConnection"; // a goose module with no ui/src/ overlay
import { noteRecalled } from "./recalledLedger"; // an existing ui/src/ (overlay) module
import { z } from "zod"; // a bare package
export const skinkOverlayCheckFixtureMarker = typeof noteRecalled + typeof z.object;
`);
writeFileSync(hostFile, `import "./__skinkOverlayCheckFixture__";\n${originalHost}`);
const fixtureOutDir = mkdtempSync(join(tmpdir(), "skink-overlay-fixture-"));
try {
  runScript("renderer", "build.mjs", null, [fixtureOutDir], {});
  runScript("services", "build.mjs", null, [join(fixtureOutDir, "SkinkServices.sys.mjs")], {});
  console.log("OK: a new ui/src/ file reachable only via the overlay (no goose counterpart) still builds in both bundles.");
} finally {
  writeFileSync(hostFile, originalHost);
  rmSync(fixtureFile, { force: true });
  rmSync(fixtureOutDir, { recursive: true, force: true });
}
