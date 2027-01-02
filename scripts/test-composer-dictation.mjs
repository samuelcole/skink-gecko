// Optional DOM (not Gecko) check: SKINK_TEST_DOM=/path/to/jsdom node scripts/test-composer-dictation.mjs
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../ui/package.json", import.meta.url));
const { build } = require("esbuild");
const dir = mkdtempSync(join(tmpdir(), "skink-composer-dictation-"));
try {
  const outfile = join(dir, "check.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("../ui/next/composerDictation.dom.test.tsx", import.meta.url))],
    bundle: true, platform: "node", format: "esm", outfile,
    plugins: [{ name: "react", setup(build) {
      build.onResolve({ filter: /^react(-dom)?(\/|$)/ }, args => ({ path: require.resolve(args.path), external: true }));
    } }],
  });
  const jsdom = require.resolve(process.env.SKINK_TEST_DOM || "jsdom");
  const result = spawnSync(process.execPath, ["--test", outfile], {
    timeout: 10_000, stdio: "inherit", env: { ...process.env, SKINK_TEST_DOM: jsdom },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
