#!/usr/bin/env python3
# Check that the new UI's bundle uses no web storage: ui/next/shell.tsx and
# every relative module it imports, transitively, may not name localStorage,
# sessionStorage or indexedDB. The UI holds no state; the agent owns it.
#   python3 scripts/check-ui-next-storage.py [repo-root]
# Packages (bare specifiers such as "react") are out of scope and not followed.
import re
import sys
from pathlib import Path

FORBIDDEN = re.compile(r"\b(localStorage|sessionStorage|indexedDB)\b")
# import/export statements with a module string, and dynamic import("...").
SPECIFIER = re.compile(
    r"""^\s*(?:import|export)\s+(?:type\s+)?(?:[^;"']*?\s+from\s+)?["']([^"']+)["']"""
    r"""|\bimport\s*\(\s*["']([^"']+)["']\s*\)""",
    re.M,
)
COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*", re.S)
ENTRY = Path("ui") / "next" / "shell.tsx"


def resolve(importer, specifier):
    base = (importer.parent / specifier).resolve()
    if base.suffix in (".ts", ".tsx"):
        candidates = [base]
    else:
        candidates = [
            Path(str(base) + ".ts"),
            Path(str(base) + ".tsx"),
            base / "index.ts",
            base / "index.tsx",
        ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def check(root):
    entry = (root / ENTRY).resolve()
    if not entry.is_file():
        return None, [f"FAIL {ENTRY}: entry point is missing"]
    visited = set()
    hits = []
    pending = [entry]
    while pending:
        path = pending.pop()
        if path in visited or path.name.endswith((".test.ts", ".test.tsx")):
            continue
        visited.add(path)
        text = path.read_text(encoding="utf-8")
        rel = path.relative_to(root.resolve()).as_posix()
        for number, line in enumerate(text.splitlines(), 1):
            for match in FORBIDDEN.finditer(line):
                hits.append(f"FAIL {rel}:{number}: uses {match.group(1)}")
        # Also without comments, which can hide an import. Not only without
        # them: a "//" inside a string isn't one.
        specifiers = {m.group(1) or m.group(2) for t in (text, COMMENT.sub("", text)) for m in SPECIFIER.finditer(t)}
        for specifier in sorted(specifiers):
            if not specifier.startswith("."):
                # Bare specifiers are packages, out of scope: not followed.
                continue
            target = resolve(path, specifier)
            if target is None:
                hits.append(f"FAIL {rel}: import {specifier} doesn't resolve to a .ts or .tsx file")
                continue
            pending.append(target)
    return len(visited), hits


def main(argv):
    root = Path(argv[1]) if len(argv) > 1 else Path(__file__).resolve().parent.parent
    count, hits = check(root)
    if count is None:
        for line in hits:
            print(line)
        return 1
    if hits:
        for line in hits:
            print(line)
        print(f"FAIL ui/next's source check: {len(hits)} problem(s) in {count} files reachable from {ENTRY.as_posix()}")
        return 1
    print(f"ok   ui/next's source check: {count} files reachable, no localStorage/sessionStorage/indexedDB")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
