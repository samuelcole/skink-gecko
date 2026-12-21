#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Checks the invariant ui/src/ depends on: it's an overlay on the pinned
// goose checkout's src/, so any file placed there (not just the files
// moved out of the fork so far) is used in preference to a same-named
// goose file, and its own imports still resolve (a sibling goose file, a
// sibling overlay file, a "skink/"/"desktop/"-aliased import in the
// services build, or a bare package via goose/ui/desktop/node_modules or
// goose/ui/node_modules).
//
// Both checks below run entirely inside a scratch copy: `git archive
// HEAD` into a fresh mkdtemp directory, plus an APFS clone (`cp -c -R`,
// cheap regardless of goose/'s size) of goose/ alongside it. Nothing is
// ever written into this worktree or its goose/ checkout. A SIGKILL mid-
// check can leave that scratch directory sitting in /tmp, but it can
// never leave a change in a tracked file or in goose/, since none of this
// script's writes ever target either.
//
// 1. Builds the renderer and services bundles twice each inside the
//    scratch copy: once at the commit before this unit moved any file
//    into ui/src/ (BASE_SHA below), once at the current tree, both with
//    an added plugin that records every module the build actually
//    loaded. For each bundle, every file BASE reached by loading it from
//    the goose checkout must still exist under ui/src/, and must be
//    reached from there now instead of from goose/ (so a file deleted
//    from ui/src/ after being moved is caught, not silently served from
//    goose/ again); a bundle whose BASE run reached nothing that way
//    would make this vacuously true, so that's treated as a failure
//    instead. A plain sweep over every file currently under ui/src/
//    backs this up, in case some other, newly reachable path in the
//    current build loads one of them from goose/ without BASE ever
//    having reached it.
// 2. Inside the same scratch copy, writes scratch files directly under
//    ui/src/ that import a goose module, an overlay module and a bare
//    package found only via goose/ui/desktop/node_modules (a pnpm
//    workspace symlink, not hoisted to goose/ui/node_modules), and edits
//    existing files (in scratch only) to import them: an overlay file
//    (exercising a relative import's own fallback), a goose file (the
//    reverse fallback, for one gecko.patch might patch), and
//    scripts/services/index.js (a "skink/" alias import, and a plain
//    relative import reaching into goose's src/ from outside both
//    trees). Then it builds both bundles again (the real, unmodified
//    scripts) and checks they still succeed. This is what (1) alone
//    can't catch: a *new* file under ui/src/ that has no pre-existing
//    goose counterpart to redirect from, reached by every path that can
//    lead into the overlay this check knows to exercise (it doesn't
//    cover every possible path into the overlay, only these).
//
// Usage: node scripts/check-module-moves.mjs
// (needs ./goose fetched per scripts/fetch-goose.sh, and goose/ui's
// dependencies installed per scripts/build-renderer.sh)

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const GOOSE_COMMIT = /GOOSE_COMMIT=(\S+)/.exec(readFileSync(join(repoRoot, "goose.txt"), "utf8"))[1];
let gooseHead;
try {
  gooseHead = execFileSync("git", ["-C", join(repoRoot, "goose"), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch {
  console.error("./goose is not checked out. Run scripts/fetch-goose.sh first.");
  process.exit(1);
}
if (gooseHead !== GOOSE_COMMIT) {
  console.error(`./goose is at ${gooseHead}, not the pinned ${GOOSE_COMMIT}. Run scripts/fetch-goose.sh first.`);
  process.exit(1);
}
if (!existsSync(join(repoRoot, "goose/ui/node_modules"))) {
  console.error("goose/ui/node_modules is missing. Install goose/ui's dependencies first (see scripts/build-renderer.sh: `pnpm install --frozen-lockfile` under `source bin/activate-hermit`).");
  process.exit(1);
}
if (!existsSync(join(repoRoot, "goose/ui/desktop/src/i18n/compiled/en.json"))) {
  console.error("The renderer's i18n isn't compiled. Run `pnpm run i18n:compile` in goose/ui/desktop first (see scripts/build-renderer.sh).");
  process.exit(1);
}

// The commit right before this unit moved any file into ui/src/: both
// build scripts still resolved everything straight out of the goose
// checkout, so whatever a bundle reached under goose/'s src/ there is
// a goose file this bundle can see, not yet necessarily moved. Overridable
// for a future rebase that changes this commit's reachability.
const BASE_SHA = process.env.SKINK_MOVE_BASE_SHA || "f5a6ef84210eae76d44efecf9577564d5c060fbd";
// The commit right after the move: its ui/moved-from-goose.txt (since
// deleted; read here from history, not from the tree) is the fixed,
// authoritative list of files that actually moved, as opposed to every
// file BASE's build happened to reach via goose/ (which also includes
// goose's own, never-moved utilities). Driving check 1 off this instead
// of ui/src/'s live listing means a file later deleted from ui/src/ is
// still caught, instead of silently dropping out of the check.
const MOVE_SHA = "6d0981a5f2863656adbf5dd5783573cfa19a34f1";
const MOVED_PATHS = execFileSync("git", ["show", `${MOVE_SHA}:ui/moved-from-goose.txt`], { cwd: repoRoot, encoding: "utf8" }).trim().split("\n");

function listFilesUnder(root) {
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

function baseSource(dir, file) {
  return execFileSync("git", ["show", `${BASE_SHA}:scripts/${dir}/${file}`], { cwd: repoRoot, encoding: "utf8" });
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

// Everything this check builds or edits lives under this one scratch
// directory, removed in `finally` below. SIGINT/SIGTERM try to remove it
// too, as a courtesy; a SIGKILL (which no process can catch) can still
// leave it behind in /tmp, but since nothing is ever written outside it,
// that's the worst a kill at any point can do.
// Resolved to its real path immediately: on macOS, mkdtempSync's own
// return value is under /var/folders/..., but Vite/Rollup's module ids
// (unlike esbuild's cwd-relative metafile keys) come back realpath'd,
// under /private/var/folders/...; every absolute-path comparison below
// needs both sides canonicalized the same way or they silently never match.
const scratchRoot = realpathSync(mkdtempSync(join(tmpdir(), "skink-module-check-")));
let scratchRemoved = false;
function removeScratch() {
  if (scratchRemoved) return;
  scratchRemoved = true;
  rmSync(scratchRoot, { recursive: true, force: true });
}
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    removeScratch();
    process.exit(sig === "SIGINT" ? 130 : 143);
  });
}

try {
  execFileSync("sh", ["-c", 'git archive "$1" | tar -x -C "$2"', "--", "HEAD", scratchRoot], { cwd: repoRoot, encoding: "utf8" });
  // -c clones (APFS copy-on-write): instant and no extra disk use up
  // front, however large goose/ is, unlike a plain recursive copy.
  execFileSync("cp", ["-c", "-R", join(repoRoot, "goose"), join(scratchRoot, "goose")], { encoding: "utf8" });

  const desktopDir = join(scratchRoot, "goose/ui/desktop");
  const gooseSrcAbs = join(desktopDir, "src");
  const repoUiSrcAbs = join(scratchRoot, "ui/src");
  const rendererScript = join(scratchRoot, "scripts/renderer/build.mjs");
  const servicesScript = join(scratchRoot, "scripts/services/build.mjs");
  const headRendererSource = readFileSync(rendererScript, "utf8");
  const headServicesSource = readFileSync(servicesScript, "utf8");
  const baseRendererSource = baseSource("renderer", "build.mjs");
  const baseServicesSource = baseSource("services", "build.mjs");

  function runInScratch(scriptPath, source, args, env) {
    writeFileSync(scriptPath, source);
    try {
      execFileSync(process.execPath, [scriptPath, ...args], {
        cwd: desktopDir,
        env: { ...process.env, ...env },
        stdio: ["ignore", "ignore", "pipe"],
        encoding: "utf8",
      });
    } catch (err) {
      process.stderr.write(`${scriptPath} build failed:\n${err.stderr || err.message}\n`);
      err.__reported = true;
      throw err;
    }
  }
  function runInstrumented(scriptPath, source, args, listOut) {
    runInScratch(scriptPath, source, args, { LIST_OUT: listOut });
    return readFileSync(listOut, "utf8").trim().split("\n").filter(Boolean);
  }

  // esbuild's metafile keys are relative to the build's own cwd
  // (desktopDir); Rollup/Vite's module ids are already absolute.
  // Normalize both the same way before asking whether an entry is under
  // goose's src/ or ui/src/.
  function toAbs(entry) {
    return resolve(desktopDir, entry.split("?")[0]);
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

  let failed = false;

  // --- Check 1 ---
  {
    const rendererList = runInstrumented(rendererScript, injectRenderer(headRendererSource), [join(scratchRoot, "renderer-out")], join(scratchRoot, "list-renderer-head.txt"));
    const servicesList = runInstrumented(servicesScript, injectServices(headServicesSource), [join(scratchRoot, "SkinkServices.sys.mjs")], join(scratchRoot, "list-services-head.txt"));
    const baseRendererList = runInstrumented(rendererScript, injectRenderer(baseRendererSource), [join(scratchRoot, "renderer-out-base")], join(scratchRoot, "list-renderer-base.txt"));
    const baseServicesList = runInstrumented(servicesScript, injectServices(baseServicesSource), [join(scratchRoot, "SkinkServices.sys.mjs.base")], join(scratchRoot, "list-services-base.txt"));

    const uiSrcFilesNow = listFilesUnder(repoUiSrcAbs); // used only for the blanket safety-net sweep below.
    const bundles = {
      renderer: { head: rendererList, base: baseRendererList },
      services: { head: servicesList, base: baseServicesList },
    };

    const failures = [];
    for (const [name, { head, base }] of Object.entries(bundles)) {
      const headGoose = relsUnder(gooseSrcAbs, head);
      const headUiSrc = relsUnder(repoUiSrcAbs, head);
      // Restricted to MOVED_PATHS: BASE's build also reaches goose's own,
      // never-moved utilities, which this bundle can't vouch for moving.
      const baseGoose = new Set([...relsUnder(gooseSrcAbs, base)].filter((rel) => MOVED_PATHS.includes(rel)));
      if (baseGoose.size === 0) {
        failures.push(`${name}: its BASE (pre-move) build reached none of the ${MOVED_PATHS.length} moved files via goose/, so this bundle can't confirm the move happened for any of them`);
      }
      for (const rel of baseGoose) {
        if (!existsSync(join(repoUiSrcAbs, rel))) failures.push(`${name}: ${rel} (reached via goose/ at BASE) no longer exists under ui/src/`);
        if (!headUiSrc.has(rel)) failures.push(`${name}: ${rel} isn't loaded from ui/src/ now, though BASE loaded it from goose/`);
        if (headGoose.has(rel)) failures.push(`${name}: ${rel} still also loads from the goose tree`);
      }
      // A plain safety net, independent of what BASE happened to reach:
      // nothing currently under ui/src/ should load from goose/ in this
      // bundle, whether or not BASE's own entry points ever touched it.
      for (const rel of headGoose) {
        if (uiSrcFilesNow.includes(rel)) failures.push(`${name}: ${rel} loaded from the goose tree instead of ui/src/`);
      }
    }
    if (failures.length) {
      console.error(`${failures.length} failure(s) checking the move against BASE (${BASE_SHA}):`);
      for (const f of [...new Set(failures)]) console.error("  " + f);
      failed = true;
    } else {
      console.log(`OK: every file BASE reached via goose/ is now reached via ui/src/ instead, and still exists there, for both bundles (renderer: ${rendererList.length} modules now, ${baseRendererList.length} at BASE; services: ${servicesList.length} modules now, ${baseServicesList.length} at BASE).`);
    }
  }

  if (failed) {
    const err = new Error("check 1 failed");
    err.__reported = true;
    throw err;
  }

  // --- Check 2 (scratch-only: every write below lands inside scratchRoot) ---
  {
    const hostFile = join(repoUiSrcAbs, "skink/memory/types.ts"); // reachable from both bundles
    const fixtureFile = join(repoUiSrcAbs, "skink/memory/__skinkOverlayCheckFixture__.ts");
    const gooseImporter = join(gooseSrcAbs, "acp/config.ts"); // reachable from both bundles, untouched by gecko.patch
    const gooseSiblingFixture = join(repoUiSrcAbs, "acp/__skinkGooseSiblingCheckFixture__.ts");
    const aliasFixture = join(repoUiSrcAbs, "skink/__skinkAliasCheckFixture__.ts");
    const servicesIndex = join(scratchRoot, "scripts/services/index.js");
    for (const f of [hostFile, gooseImporter, servicesIndex]) {
      if (!existsSync(f)) {
        console.error(`${f} is missing; update the fixture's host file in check-module-moves.mjs.`);
        process.exit(1);
      }
    }

    writeFileSync(fixtureFile, `// Scratch fixture written by scripts/check-module-moves.mjs, inside a
// scratch copy of the tree removed when the check finishes. Never committed.
import "../../acp/acpConnection"; // a goose module with no ui/src/ overlay
import { noteRecalled } from "./recalledLedger"; // an existing ui/src/ (overlay) module
import { z } from "zod"; // a bare package
export const skinkOverlayCheckFixtureMarker = typeof noteRecalled + typeof z.object;
`);
    writeFileSync(hostFile, `import "./__skinkOverlayCheckFixture__";\n${readFileSync(hostFile, "utf8")}`);

    writeFileSync(gooseSiblingFixture, `// Scratch fixture written by scripts/check-module-moves.mjs, inside a
// scratch copy of the tree removed when the check finishes. Never committed.
import { GOOSE_EXT_AGENT_REQUESTS } from "@aaif/goose-acp-client"; // a bare package found only via goose/ui/desktop/node_modules
export const skinkGooseSiblingCheckFixtureMarker = typeof GOOSE_EXT_AGENT_REQUESTS;
`);
    writeFileSync(gooseImporter, `import "./__skinkGooseSiblingCheckFixture__";\n${readFileSync(gooseImporter, "utf8")}`);

    writeFileSync(aliasFixture, `// Scratch fixture written by scripts/check-module-moves.mjs, inside a
// scratch copy of the tree removed when the check finishes. Never committed.
export const skinkAliasCheckFixtureMarker = true;
`);
    writeFileSync(servicesIndex, `${readFileSync(servicesIndex, "utf8")}
export * as __skinkGooseSiblingCheck from "desktop/acp/config"; // the goose file edited above, reached only for this check
export {skinkAliasCheckFixtureMarker} from "skink/__skinkAliasCheckFixture__"; // the overlay-only file via the "skink/" alias
export * as __skinkCrossTreeCheck from "../../goose/ui/desktop/src/skink/memory/types"; // a plain relative import, from outside both trees, that lands on a moved file
`);

    runInScratch(rendererScript, headRendererSource, [join(scratchRoot, "fixture-renderer-out")], {});
    runInScratch(servicesScript, headServicesSource, [join(scratchRoot, "fixture-services-out/SkinkServices.sys.mjs")], {});
    console.log('OK: a new ui/src/ file reachable only via the overlay (no goose counterpart) still builds in both bundles, imported from an overlay file, a goose file, a services "skink/" alias and a bare package only in goose/ui/desktop/node_modules.');
  }
} catch (err) {
  if (!err.__reported) process.stderr.write(`${err.stack || err}\n`);
  removeScratch();
  process.exit(1);
}
removeScratch();
