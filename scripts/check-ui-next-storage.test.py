#!/usr/bin/env python3
# Tests for scripts/check-ui-next-storage.py, on fixture trees in temporary folders.
#   python3 scripts/check-ui-next-storage.test.py
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHECK = HERE / "check-ui-next-storage.py"


def write(root, rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def run(root):
    result = subprocess.run(
        [sys.executable, str(CHECK), str(root)],
        capture_output=True, text=True,
    )
    return result.returncode, result.stdout


class StorageCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_clean_tree_passes(self):
        write(self.root, "ui/next/shell.tsx",
              'import { a } from "./a.ts";\nimport { b } from "../src/b.ts";\nexport const x = a + b;\n')
        write(self.root, "ui/next/a.ts", "export const a = 1;\n")
        write(self.root, "ui/src/b.ts", "export const b = 2;\n")
        code, out = run(self.root)
        self.assertEqual(code, 0, out)
        self.assertIn("ok   ui/next's source check: 3 files reachable", out)

    def test_transitive_localstorage_fails_with_file_and_line(self):
        write(self.root, "ui/next/shell.tsx",
              'import { a } from "./a.ts";\nexport const x = a;\n')
        write(self.root, "ui/next/a.ts",
              'import { b } from "./b.ts";\nexport const a = b;\n')
        write(self.root, "ui/next/b.ts",
              '// state\nexport function load() {\n  return localStorage.getItem("k");\n}\n')
        code, out = run(self.root)
        self.assertEqual(code, 1, out)
        self.assertIn("FAIL ui/next/b.ts:3: uses localStorage", out)

    def test_each_forbidden_identifier_is_reported(self):
        write(self.root, "ui/next/shell.tsx",
              'import "./s.ts";\n')
        write(self.root, "ui/next/s.ts",
              'const a = sessionStorage;\nconst b = indexedDB;\nconst c = window.localStorage;\n')
        code, out = run(self.root)
        self.assertEqual(code, 1, out)
        self.assertIn("ui/next/s.ts:1: uses sessionStorage", out)
        self.assertIn("ui/next/s.ts:2: uses indexedDB", out)
        self.assertIn("ui/next/s.ts:3: uses localStorage", out)

    def test_identifier_inside_a_longer_word_is_not_reported(self):
        write(self.root, "ui/next/shell.tsx",
              'export const notlocalStorage = 1;\nexport const indexedDBList = 2;\n')
        code, out = run(self.root)
        self.assertEqual(code, 0, out)

    def test_package_import_is_not_followed(self):
        write(self.root, "ui/next/shell.tsx",
              'import "some-package";\nimport { x } from "react";\nexport const y = x;\n')
        # The package sits under node_modules; a bare specifier must not reach it.
        write(self.root, "node_modules/some-package/index.ts",
              'export const z = localStorage.getItem("k");\n')
        write(self.root, "node_modules/react/index.ts",
              'export const x = sessionStorage;\n')
        code, out = run(self.root)
        self.assertEqual(code, 0, out)
        self.assertIn("ok   ui/next's source check: 1 files reachable", out)

    def test_file_not_reachable_from_entry_is_not_reported(self):
        write(self.root, "ui/next/shell.tsx", "export const x = 1;\n")
        write(self.root, "ui/next/orphan.ts", 'export const z = localStorage;\n')
        code, out = run(self.root)
        self.assertEqual(code, 0, out)

    def test_import_with_a_comment_inside_is_followed(self):
        write(self.root, "ui/next/shell.tsx", 'import { a /* one; "two" */ } from "./a.ts";\n')
        write(self.root, "ui/next/a.ts", 'export const a = localStorage;\n')
        code, out = run(self.root)
        self.assertEqual(code, 1, out)
        self.assertIn("ui/next/a.ts:1: uses localStorage", out)

    def test_test_files_are_skipped(self):
        write(self.root, "ui/next/shell.tsx", 'import "./thing.test.ts";\n')
        write(self.root, "ui/next/thing.test.ts", 'export const z = localStorage;\n')
        code, out = run(self.root)
        self.assertEqual(code, 0, out)

    def test_index_and_tsx_resolution(self):
        write(self.root, "ui/next/shell.tsx",
              'import { d } from "./dir";\nimport { c } from "./comp";\nexport const e = [d, c];\n')
        write(self.root, "ui/next/dir/index.ts", 'export const d = 1;\n')
        write(self.root, "ui/next/comp.tsx", 'export const c = sessionStorage;\n')
        code, out = run(self.root)
        self.assertEqual(code, 1, out)
        self.assertIn("FAIL ui/next/comp.tsx:1: uses sessionStorage", out)

    def test_multiline_import_and_type_import_are_followed(self):
        write(self.root, "ui/next/shell.tsx",
              'import {\n  a,\n  type B,\n} from "./a.ts";\nimport type { C } from "./c.ts";\nexport const x = [a, C];\n')
        write(self.root, "ui/next/a.ts", "export const a = 1;\n")
        write(self.root, "ui/next/c.ts", 'export type C = string;\nexport const k = indexedDB;\n')
        code, out = run(self.root)
        self.assertEqual(code, 1, out)
        self.assertIn("FAIL ui/next/c.ts:2: uses indexedDB", out)

    def test_export_from_is_followed(self):
        write(self.root, "ui/next/shell.tsx", 'export { q } from "./q.ts";\n')
        write(self.root, "ui/next/q.ts", "export const q = localStorage;\n")
        code, out = run(self.root)
        self.assertEqual(code, 1, out)
        self.assertIn("FAIL ui/next/q.ts:1: uses localStorage", out)

    def test_missing_entry_fails(self):
        code, out = run(self.root)
        self.assertEqual(code, 1, out)
        self.assertIn("entry point is missing", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
