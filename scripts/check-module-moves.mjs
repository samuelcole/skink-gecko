#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Checks the invariant ui/src/ depends on: it's an overlay on the pinned
// goose checkout's src/, so any file placed there (not just the files
// moved out of the fork so far) is used in preference to a same-named
// goose file, and its own imports still resolve (a sibling goose file, a
// sibling overlay file, a "skink/"/"desktop/"-aliased import in the
// services build, or a bare package via goose/ui/node_modules).
//
// 1. Builds the renderer and services bundles twice each: once at the
//    commit before this unit moved any file into ui/src/ (BASE_SHA below),
//    once at the current tree, both with an added plugin that records
//    every module the build actually loaded. For each bundle, every
//    ui/src/ file the BASE build reached by loading it from the goose
//    checkout must be reached from ui/src/ now, and not from goose/ any
//    more; a bundle whose BASE run reached none of them would make that
//    assertion vacuously true, so it's treated as a failure instead. A
//    plain sweep over every currently-tracked ui/src/ file backs this up,
//    in case a file unreachable from BASE's own entry points is somehow
//    still loaded from goose/ now.
// 2. Writes scratch files directly under ui/src/ (never committed, always
//    removed, even on SIGINT) that import a goose module, an overlay
//    module and a bare package, and makes existing files import them: an
//    overlay file (exercising a relative import's own fallback), a goose
//    file (the reverse fallback, for one gecko.patch might patch), and
//    scripts/services/index.js (a "skink/" alias import). Then it builds
//    both bundles again (the real, uninstrumented scripts) and checks
//    they still succeed. This is what (1) alone can't catch: a *new* file
//    under ui/src/ that has no pre-existing goose counterpart to redirect
//    from, reached by every path that can lead into the overlay.
//
// Usage: node scripts/check-module-moves.mjs
// (needs ./goose fetched per scripts/fetch-goose.sh, and goose/ui's
// dependencies installed per scripts/build-renderer.sh)

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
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
const gooseSrcAbs = join(desktopDir, "src");
const repoUiSrcAbs = join(repoRoot, "ui/src");
if (!existsSync(join(repoRoot, "goose/ui/node_modules"))) {
  console.error("goose/ui/node_modules is missing. Install goose/ui's dependencies first (see scripts/build-renderer.sh: `pnpm install --frozen-lockfile` under `source bin/activate-hermit`).");
  process.exit(1);
}
if (!existsSync(join(desktopDir, "src/i18n/compiled/en.json"))) {
  console.error("The renderer's i18n isn't compiled. Run `pnpm run i18n:compile` in goose/ui/desktop first (see scripts/build-renderer.sh).");
  process.exit(1);
}

// The commit right before this unit moved any file into ui/src/: both
// build scripts still resolved everything straight out of the goose
// checkout, so whatever a bundle reached under goose/'s src/ there is
// exactly what that bundle needs redirected to ui/src/ now. Overridable
// for a future rebase that changes this commit's reachability.
const BASE_SHA = process.env.SKINK_MOVE_BASE_SHA || "f5a6ef84210eae76d44efecf9577564d5c060fbd";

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

function headSource(dir, file) {
  return readFileSync(join(repoRoot, "scripts", dir, file), "utf8");
}
function baseSource(dir, file) {
  return execFileSync("git", ["show", `${BASE_SHA}:scripts/${dir}/${file}`], { encoding: "utf8" });
}

// Each injector adds a listing plugin to the build it wraps, using the same
// mechanism (a plugin, or esbuild's metafile) the real build already
// supports, without changing what either build does when LIST_OUT isn't
// set. Both work on the BASE script as well as the current one: the only
// anchor they depend on (each build script's own `const {build} = await
// import(...)` line) hasn't changed since BASE_SHA.
function injectRenderer(text) {
  const viteAnchor = 'const { build } = await import(pathToFileURL(resolve("../node_modules/vite/dist/node/index.js")));';
  if (!text.includes(viteAnchor)) {
    throw new Error("scripts/renderer/build.mjs no longer matches this check's anchor; update check-module-moves.mjs");
  }
  let out = 'import { writeFileSync as __skinkWriteFileSync } from "node:fs";\n' + text;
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

// A single registry of "this scratch path either didn't exist before (so
// delete it), or held this content before (so restore it)", undone on
// SIGINT as well as on every normal return path, so Ctrl-C mid-check never
// leaves a check-local file sitting in the real tree.
const edits = [];
function trackCreate(path) {
  edits.push({ path, original: null });
}
function trackEdit(path, original) {
  edits.push({ path, original });
}
function restoreAll() {
  while (edits.length) {
    const e = edits.pop();
    try {
      if (e.original === null) rmSync(e.path, { force: true, recursive: true });
      else writeFileSync(e.path, e.original);
    } catch {
      // Best effort: a SIGINT mid-restore shouldn't itself throw further.
    }
  }
}
process.on("SIGINT", () => {
  restoreAll();
  process.exit(130);
});

function runScript(dir, file, source, args, env) {
  // Written next to the real file so its own `new URL(sibling, import.meta.url)`
  // reads (bridge.js, gecko.patch, ChatModel.tsx, index.js, gecko.js, ...) still resolve.
  const tmpPath = join(repoRoot, "scripts", dir, `.module-check-${process.pid}.mjs`);
  writeFileSync(tmpPath, source);
  trackCreate(tmpPath);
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
    edits.splice(edits.findIndex((e) => e.path === tmpPath), 1);
  }
}

function runInstrumented(dir, file, source, buildOutArg) {
  const listDir = mkdtempSync(join(tmpdir(), "skink-module-list-"));
  const listOut = join(listDir, "modules.txt");
  try {
    runScript(dir, file, source, [buildOutArg], { LIST_OUT: listOut });
    return readFileSync(listOut, "utf8").trim().split("\n").filter(Boolean);
  } finally {
    rmSync(listDir, { recursive: true, force: true });
  }
}

// esbuild's metafile keys are relative to the build's own cwd (desktopDir);
// Rollup/Vite's module ids are already absolute. Normalize both the same
// way before asking whether an entry is under goose's src/ or ui/src/.
function toAbs(entry) {
  const path = entry.split("?")[0];
  return resolve(desktopDir, path);
}
function relIfUnder(baseDir, absPath) {
  const rel = relative(baseDir, absPath);
  return rel === "" || rel.startsWith("..") ? null : rel;
}
function relsUnder(baseDir, entries) {
  const out = new Set();
  for (const entry of entries) {
    const rel = relIfUnder(baseDir, toAbs(entry));
    if (rel !== null) out.add(rel);
  }
  return out;
}

// --- Check 1: every ui/src/ file a bundle reached from goose/ before this
// unit's move is now reached from ui/src/ instead, for that same bundle. ---

const buildOutDir = mkdtempSync(join(tmpdir(), "skink-module-build-"));
const baseBuildOutDir = mkdtempSync(join(tmpdir(), "skink-module-build-base-"));
let rendererList, servicesList, baseRendererList, baseServicesList;
try {
  rendererList = runInstrumented("renderer", "build.mjs", injectRenderer(headSource("renderer", "build.mjs")), buildOutDir);
  servicesList = runInstrumented("services", "build.mjs", injectServices(headSource("services", "build.mjs")), join(buildOutDir, "SkinkServices.sys.mjs"));
  baseRendererList = runInstrumented("renderer", "build.mjs", injectRenderer(baseSource("renderer", "build.mjs")), baseBuildOutDir);
  baseServicesList = runInstrumented("services", "build.mjs", injectServices(baseSource("services", "build.mjs")), join(baseBuildOutDir, "SkinkServices.sys.mjs"));
} finally {
  rmSync(buildOutDir, { recursive: true, force: true });
  rmSync(baseBuildOutDir, { recursive: true, force: true });
}

const uiSrcFiles = listFilesUnder("ui/src");
const bundles = {
  renderer: { head: rendererList, base: baseRendererList },
  services: { head: servicesList, base: baseServicesList },
};

const failures = [];
for (const [name, { head, base }] of Object.entries(bundles)) {
  const headGoose = relsUnder(gooseSrcAbs, head);
  const headUiSrc = relsUnder(repoUiSrcAbs, head);
  const baseGoose = relsUnder(gooseSrcAbs, base);
  const reachable = [...baseGoose].filter((rel) => uiSrcFiles.includes(rel));
  // Not vacuous: this bundle's own BASE run must have actually reached at
  // least one of the moved/overlay files via goose/, or the assertion
  // below about them all now coming from ui/src/ would pass for the wrong
  // reason (the bundle never loading them at all, either before or now).
  if (reachable.length === 0) {
    failures.push(`${name}: its BASE (pre-move) build reached none of the ${uiSrcFiles.length} tracked ui/src/ files via goose/, so this bundle can't confirm the move happened for any of them`);
  }
  for (const rel of reachable) {
    if (!headUiSrc.has(rel)) failures.push(`${name}: ${rel} isn't loaded from ui/src/ now, though BASE loaded it from goose/`);
    if (headGoose.has(rel)) failures.push(`${name}: ${rel} still also loads from the goose tree`);
  }
  // A plain safety net, independent of what BASE happened to reach: nothing
  // currently tracked under ui/src/ should load from goose/ in this
  // bundle, whether or not BASE's own entry points ever touched it.
  for (const rel of headGoose) {
    if (uiSrcFiles.includes(rel)) failures.push(`${name}: ${rel} loaded from the goose tree instead of ui/src/`);
  }
}
if (failures.length) {
  console.error(`${failures.length} failure(s) checking the move against BASE (${BASE_SHA}):`);
  for (const f of [...new Set(failures)]) console.error("  " + f);
  process.exit(1);
}
console.log(`OK: every ui/src/ file BASE reached via goose/ is now reached via ui/src/ instead, for both bundles (renderer: ${rendererList.length} modules now, ${baseRendererList.length} at BASE; services: ${servicesList.length} modules now, ${baseServicesList.length} at BASE).`);

// --- Check 2: a brand-new ui/src/ file (no goose counterpart to redirect
// from) still resolves along every path that can reach the overlay: from
// an existing overlay file, from a goose file (the reverse direction), and
// from a services "skink/" alias import. ---

const hostFile = join(repoRoot, "ui/src/skink/memory/types.ts"); // reachable from both bundles
const fixtureFile = join(repoRoot, "ui/src/skink/memory/__skinkOverlayCheckFixture__.ts");
const gooseImporter = join(desktopDir, "src/acp/config.ts"); // reachable from both bundles, untouched by gecko.patch
const gooseSiblingFixture = join(repoUiSrcAbs, "acp/__skinkGooseSiblingCheckFixture__.ts");
const aliasFixture = join(repoUiSrcAbs, "skink/__skinkAliasCheckFixture__.ts");
const servicesIndex = join(repoRoot, "scripts/services/index.js");
for (const f of [hostFile, gooseImporter, servicesIndex]) {
  if (!existsSync(f)) {
    console.error(`${f} is missing; update the fixture's host file in check-module-moves.mjs.`);
    process.exit(1);
  }
}

const fixtureOutDir = mkdtempSync(join(tmpdir(), "skink-overlay-fixture-"));
try {
  writeFileSync(fixtureFile, `// Scratch fixture written and removed by scripts/check-module-moves.mjs. Never committed.
import "../../acp/acpConnection"; // a goose module with no ui/src/ overlay
import { noteRecalled } from "./recalledLedger"; // an existing ui/src/ (overlay) module
import { z } from "zod"; // a bare package
export const skinkOverlayCheckFixtureMarker = typeof noteRecalled + typeof z.object;
`);
  trackCreate(fixtureFile);
  const originalHost = readFileSync(hostFile, "utf8");
  writeFileSync(hostFile, `import "./__skinkOverlayCheckFixture__";\n${originalHost}`);
  trackEdit(hostFile, originalHost);

  writeFileSync(gooseSiblingFixture, `// Scratch fixture written and removed by scripts/check-module-moves.mjs. Never committed.
export const skinkGooseSiblingCheckFixtureMarker = true;
`);
  trackCreate(gooseSiblingFixture);
  const originalGooseImporter = readFileSync(gooseImporter, "utf8");
  writeFileSync(gooseImporter, `import "./__skinkGooseSiblingCheckFixture__";\n${originalGooseImporter}`);
  trackEdit(gooseImporter, originalGooseImporter);

  writeFileSync(aliasFixture, `// Scratch fixture written and removed by scripts/check-module-moves.mjs. Never committed.
export const skinkAliasCheckFixtureMarker = true;
`);
  trackCreate(aliasFixture);
  const originalServicesIndex = readFileSync(servicesIndex, "utf8");
  writeFileSync(servicesIndex, `${originalServicesIndex}
export * as __skinkGooseSiblingCheck from "desktop/acp/config"; // the goose file edited above, reached only for this check
export {skinkAliasCheckFixtureMarker} from "skink/__skinkAliasCheckFixture__"; // the overlay-only file via the "skink/" alias
`);
  trackEdit(servicesIndex, originalServicesIndex);

  runScript("renderer", "build.mjs", headSource("renderer", "build.mjs"), [fixtureOutDir], {});
  runScript("services", "build.mjs", headSource("services", "build.mjs"), [join(fixtureOutDir, "SkinkServices.sys.mjs")], {});
  console.log("OK: a new ui/src/ file reachable only via the overlay (no goose counterpart) still builds in both bundles, imported from an overlay file, a goose file and a services \"skink/\" alias.");
} finally {
  restoreAll();
  rmSync(fixtureOutDir, { recursive: true, force: true });
}
