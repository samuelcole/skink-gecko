/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The new UI's own bundle (behind skink.ui.next; see SKK-428). Entirely
// separate from scripts/renderer/build.mjs, which still builds the old UI
// out of the pinned goose fork: this config resolves nothing from ./goose
// (there is no alias into it anywhere below), so the new bundle can never
// pull in a goose file by accident. scripts/build-renderer.sh runs
// `npm run build -- --outDir <path>` from this directory for the real
// build, into the slot's browser/base/content/skink/next/, the same way it
// already does for the old UI's own output directory.
//
//   cd ui && npm run build -- --outDir /tmp/out

import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

/** Emits modules.json next to the bundle: every module id Rollup actually
 * pulled into it, so scripts/check.sh can fail a packaged build whose
 * bundle still reaches into goose/ or the fork's ui/desktop (see its own
 * comment). Fails loudly, rather than writing an empty list, if a future
 * Rollup drops the `moduleIds` field this reads. */
function moduleList(): Plugin {
  return {
    name: "skink-ui-next-module-list",
    generateBundle(_options, bundle) {
      const modules = new Set<string>();
      for (const file of Object.values(bundle)) {
        if (file.type !== "chunk") continue;
        const ids = file.moduleIds ?? Object.keys(file.modules ?? {});
        if (!ids.length) throw new Error("skink-ui-next-module-list: chunk " + file.fileName + " reports no modules");
        for (const id of ids) modules.add(id);
      }
      if (!modules.size) throw new Error("skink-ui-next-module-list: the bundle has no modules at all");
      this.emitFile({
        type: "asset",
        fileName: "modules.json",
        source: JSON.stringify([...modules].sort(), null, 2) + "\n",
      });
    },
  };
}

export default defineConfig({
  root: here,
  plugins: [react(), moduleList()],
  // Chrome documents have no Node `process` global; React itself reads
  // `process.env.NODE_ENV` at module load (a ReferenceError there, not
  // merely `undefined`, since `process` itself doesn't exist). A normal
  // Vite app gets this define for free from its own dev server/HTML
  // pipeline; library mode does not, so it's set explicitly here.
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: here + "dist",
    // Not true: in the real build (scripts/build-renderer.sh), outDir is the
    // slot's browser/base/content/skink/next/, which already holds
    // shell.xhtml (copied there by scripts/apply.sh/slot.sh from src/, like
    // every other Skink chrome file) before this runs. Emptying it would
    // delete that file along with any stale shell.js/modules.json.
    emptyOutDir: false,
    target: "esnext",
    modulePreload: false,
    lib: {
      entry: here + "next/shell.tsx",
      formats: ["es"],
      fileName: () => "shell.js",
    },
  },
});
