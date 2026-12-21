#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Checks the invariant ui/src/ depends on: it's an overlay on the pinned
// goose checkout's src/, so any file placed there (not just the files
// moved out of the fork so far) is used in preference to a same-named
// goose file, and its own imports still resolve (a sibling goose file, a
// sibling overlay file, a "skink/"/"desktop/"-aliased import in the
// services build, or a bare package found only in goose/ui/desktop's own
// node_modules or in goose/ui/node_modules).
//
// This checks the working tree as it currently is, uncommitted changes
// included, not a commit: both checks below build entirely inside a
// scratch copy of it (every tracked and untracked, non-ignored file,
// listed by `git ls-files -co --exclude-standard`, plus a clone of
// goose/, which that listing excludes), never writing into the real
// worktree or its goose/ checkout. A SIGKILL mid-check can leave that
// scratch directory sitting in a temp dir, but it can never leave a
// change in a tracked file or in goose/, since none of this script's
// writes ever target either.
//
// 1. Reads ui/moved-from-goose.txt, the fixed list of paths this repo
//    took over from the pinned goose fork, and builds the renderer and
//    services bundles once each, with an added plugin that records every
//    module each build actually loaded. For each listed path, asserts it
//    still exists under ui/src/, that at least one of the two bundles
//    reaches it at all (so a moved file nothing imports any more fails,
//    rather than silently passing, until the list is pruned to match),
//    and that every bundle reaching it loads it from ui/src/, never from
//    goose/. A plain sweep over every file currently under ui/src/ backs
//    this up, in case some other, unlisted path is loaded from goose/
//    instead.
// 2. Inside the same scratch copy, writes scratch files directly under
//    ui/src/ that import a goose module, an overlay module and a bare
//    package found only via goose/ui/desktop/node_modules (a pnpm
//    workspace symlink, not hoisted to goose/ui/node_modules), and edits
//    existing files (in scratch only) to import them: an overlay file
//    (exercising a relative import's own fallback), a goose file (the
//    reverse fallback, for one gecko.patch might patch), and
//    scripts/services/index.js (a "skink/" alias import, and a plain
//    relative import reaching into goose's src/ from outside both
//    trees). It builds both bundles again, instrumented the same way as
//    (1), and asserts *which* file each case actually loaded, not just
//    that the build succeeded: in particular, the cross-tree case's
//    target must be loaded from ui/src/, and not also from goose/. This
//    is what (1) alone can't catch: a *new* file under ui/src/ that has
//    no pre-existing goose counterpart to redirect from, reached by every
//    path that can lead into the overlay this check knows to exercise (it
//    doesn't cover every possible path into the overlay, only these).
//
// Usage: node scripts/check-module-moves.mjs
// (needs ./goose fetched per scripts/fetch-goose.sh, and goose/ui's
// dependencies installed per scripts/build-renderer.sh)

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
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

const MOVED_PATHS = readFileSync(join(repoRoot, "ui/moved-from-goose.txt"), "utf8")
  .split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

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

// Each injector adds a listing plugin to the build it wraps, using the same
// mechanism (a plugin, or esbuild's metafile) the real build already
// supports, without changing what either build does when LIST_OUT isn't set.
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
// leave it behind in a temp dir, but since nothing is ever written
// outside it, that's the worst a kill at any point can do.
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

// Every tracked and untracked, non-ignored file (goose/ is ignored, and
// cloned separately below): copied individually rather than through
// `git archive`, so an uncommitted change is covered too, matching what a
// build actually run against this tree would see. A symlink (tooling such
// as .claude/skills -> ../.agents/skills, not a build input) is recreated
// as a symlink rather than read through, since its target needn't even be
// a plain file.
function copyWorkingTree(src, dest) {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: src, encoding: "utf8" })
    .split("\n").filter(Boolean);
  for (const rel of files) {
    // A tracked file deleted in the working tree is still listed; skip it,
    // so the copy matches the working tree and check 1 reports it missing.
    const stat = lstatSync(join(src, rel), { throwIfNoEntry: false });
    if (!stat) continue;
    const target = join(dest, rel);
    mkdirSync(dirname(target), { recursive: true });
    if (stat.isSymbolicLink()) {
      symlinkSync(readlinkSync(join(src, rel)), target);
    } else {
      copyFileSync(join(src, rel), target);
    }
  }
}

// An APFS clone (`cp -c`) is instant and uses no extra disk up front,
// however large goose/ is, unlike a plain recursive copy; `-R` alone
// preserves a symlink (a pnpm workspace package, say) as a symlink. One
// path is excluded by walking it specially instead of bulk-copying it:
// goose/ui/desktop/node_modules/.vite-temp is Vite's own transient cache,
// which can be deleted and recreated while this runs, and `cp` aborts
// outright if a file it's statted disappears before it's copied.
const EXCLUDE_FROM_GOOSE_CLONE = ["ui", "desktop", "node_modules", ".vite-temp"];
function cloneGoose(src, dest) {
  (function walk(s, d, remaining) {
    mkdirSync(d, { recursive: true });
    for (const entry of readdirSync(s, { withFileTypes: true })) {
      if (remaining.length === 1 && entry.name === remaining[0]) continue; // the excluded leaf itself.
      const sp = join(s, entry.name);
      const dp = join(d, entry.name);
      if (remaining.length > 1 && entry.name === remaining[0] && entry.isDirectory()) {
        walk(sp, dp, remaining.slice(1)); // descend only along the excluded path; bulk-clone everything else.
      } else {
        execFileSync("cp", ["-c", "-R", sp, dp], { encoding: "utf8" });
      }
    }
  })(src, dest, EXCLUDE_FROM_GOOSE_CLONE);
}

try {
  copyWorkingTree(repoRoot, scratchRoot);
  cloneGoose(join(repoRoot, "goose"), join(scratchRoot, "goose"));

  const desktopDir = join(scratchRoot, "goose/ui/desktop");
  const gooseSrcAbs = join(desktopDir, "src");
  const repoUiSrcAbs = join(scratchRoot, "ui/src");
  const rendererScript = join(scratchRoot, "scripts/renderer/build.mjs");
  const servicesScript = join(scratchRoot, "scripts/services/build.mjs");
  const rendererSource = readFileSync(rendererScript, "utf8");
  const servicesSource = readFileSync(servicesScript, "utf8");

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
  // Normalize both the same way before comparing paths.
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
  function absSet(entries) {
    return new Set(entries.map(toAbs));
  }

  let failed = false;

  // --- Check 1 ---
  {
    const rendererList = runInstrumented(rendererScript, injectRenderer(rendererSource), [join(scratchRoot, "renderer-out")], join(scratchRoot, "list-renderer.txt"));
    const servicesList = runInstrumented(servicesScript, injectServices(servicesSource), [join(scratchRoot, "SkinkServices.sys.mjs")], join(scratchRoot, "list-services.txt"));
    const bundles = { renderer: rendererList, services: servicesList };
    const uiSrcFilesNow = listFilesUnder(repoUiSrcAbs);

    const failures = [];
    for (const rel of MOVED_PATHS) {
      if (!existsSync(join(repoUiSrcAbs, rel))) {
        failures.push(`${rel} is listed in ui/moved-from-goose.txt but no longer exists under ui/src/`);
        continue;
      }
      let reachedAnywhere = false;
      for (const [name, list] of Object.entries(bundles)) {
        const fromUiSrc = relsUnder(repoUiSrcAbs, list).has(rel);
        const fromGoose = relsUnder(gooseSrcAbs, list).has(rel);
        if (fromUiSrc || fromGoose) reachedAnywhere = true;
        if (fromGoose) failures.push(`${name}: ${rel} is loaded from the goose tree instead of ui/src/`);
      }
      if (!reachedAnywhere) {
        failures.push(`${rel} isn't reached by either bundle any more; prune it from ui/moved-from-goose.txt if nothing imports it`);
      }
    }
    // A plain safety net, independent of the list above: nothing currently
    // under ui/src/ should load from goose/ in either bundle.
    for (const [name, list] of Object.entries(bundles)) {
      for (const rel of relsUnder(gooseSrcAbs, list)) {
        if (uiSrcFilesNow.includes(rel)) failures.push(`${name}: ${rel} loaded from the goose tree instead of ui/src/`);
      }
    }
    if (failures.length) {
      console.error(`${failures.length} failure(s) checking the ${MOVED_PATHS.length} moved paths against the current tree:`);
      for (const f of [...new Set(failures)]) console.error("  " + f);
      failed = true;
    } else {
      console.log(`OK: every one of the ${MOVED_PATHS.length} moved paths exists, is reached, and loads from ui/src/ rather than goose/ (renderer: ${rendererList.length} modules; services: ${servicesList.length} modules).`);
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

    const rendererList = runInstrumented(rendererScript, injectRenderer(rendererSource), [join(scratchRoot, "fixture-renderer-out")], join(scratchRoot, "list-fixture-renderer.txt"));
    const servicesList = runInstrumented(servicesScript, injectServices(servicesSource), [join(scratchRoot, "fixture-services-out/SkinkServices.sys.mjs")], join(scratchRoot, "list-fixture-services.txt"));
    const rendererAbs = absSet(rendererList);
    const servicesAbs = absSet(servicesList);
    const typesUiSrc = join(repoUiSrcAbs, "skink/memory/types.ts");
    const typesGoose = join(gooseSrcAbs, "skink/memory/types.ts");

    const failures = [];
    if (!rendererAbs.has(fixtureFile)) failures.push("renderer: the overlay-sibling fixture wasn't loaded");
    if (!servicesAbs.has(fixtureFile)) failures.push("services: the overlay-sibling fixture wasn't loaded");
    if (!rendererAbs.has(gooseSiblingFixture)) failures.push("renderer: the goose-sibling fixture wasn't loaded");
    if (!servicesAbs.has(gooseSiblingFixture)) failures.push("services: the goose-sibling fixture wasn't loaded");
    if (!servicesAbs.has(aliasFixture)) failures.push('services: the "skink/" alias fixture wasn\'t loaded');
    if (!servicesAbs.has(typesUiSrc)) failures.push("services: the cross-tree import didn't load ui/src/skink/memory/types.ts");
    if (servicesAbs.has(typesGoose)) failures.push("services: the cross-tree import also loaded the goose copy of skink/memory/types.ts");
    if (failures.length) {
      console.error(`${failures.length} failure(s) in check 2:`);
      for (const f of failures) console.error("  " + f);
      const err = new Error("check 2 failed");
      err.__reported = true;
      throw err;
    }
    console.log('OK: a new ui/src/ file reachable only via the overlay (no goose counterpart) loads, by name, from an overlay file, a goose file, a services "skink/" alias and a plain relative import from outside both trees, and the cross-tree case loads the ui/src/ copy, never the goose one.');
  }
} catch (err) {
  if (!err.__reported) process.stderr.write(`${err.stack || err}\n`);
  removeScratch();
  process.exit(1);
}
removeScratch();
