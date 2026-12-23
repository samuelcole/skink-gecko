"""Run the offline Gecko journeys with ./mach python. See README.md."""

import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import e2e
from test_journeys import Journeys
from test_native import Native


CASES = {
    "first_run": "Setup and cancel",
    "installed_model": "Select an installed model and receive a reply",
    "gateway_history": "Chat lifecycle, history search and provider isolation",
    "gateway": "Open and read a local page",
    "gateway_actions": "Approve a form submission",
    "gateway_takeover": "Take over before submission",
    "site_relay": "Grant site access for this session",
    "memory_consent": "Memory off by default",
    "native_recall": "Recall from fixture memory",
    "otari_oauth": "Connect search, query and disconnect",
    "otari_search": "Keep chat credentials separate from search",
}
# These run in the new UI (skink.ui.next); the others in the old one.
NEW_UI_CASES = {
    "walden": "Ask about the open page, and follow up",
}


def revision(value):
    if not re.fullmatch("[0-9a-f]{40}", value):
        raise argparse.ArgumentTypeError("expected a full Git commit ID")
    return value


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def journey(args, name):
    directory = args.output / name
    directory.mkdir()
    method = "test_" + name
    if name in NEW_UI_CASES:
        Journeys.app_src, Journeys.model, Journeys.output = args.app, args.model, directory
        case = Journeys(method)
    else:
        e2e.args = SimpleNamespace(app=args.app, gguf=str(args.model), output=directory)
        case = Native(method)
    with (directory / "result.txt").open("w") as log:
        result = unittest.TextTestRunner(stream=log, verbosity=2).run(case)
    shots = sorted(p.name for p in directory.glob("*.png") if p.stat().st_size)
    failures = []
    if not result.wasSuccessful() or result.skipped or result.expectedFailures:
        failures.append("See result.txt")
    if method + ".png" not in shots:
        failures.append("Missing final screenshot")
    record = {
        "journey": (CASES | NEW_UI_CASES)[name],
        "status": "failed" if failures else "passed",
        "problems": failures,
        "screenshots": shots,
    }
    catalog = directory / "page-tools.json"
    if catalog.is_file():
        tools = json.loads(catalog.read_text())
        record["missing_required"] = tools["missing_required"]
        record["absent_optional"] = sorted(set(tools["absent"]) - set(tools["missing_required"]))
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("output", type=Path, help="new evidence directory")
    parser.add_argument("--package-revision", type=revision, required=True)
    parser.add_argument("--agent-revision", type=revision, required=True)
    args = parser.parse_args()
    args.app = args.app.resolve()
    args.model = args.model.resolve()
    if args.output.exists():
        parser.error("choose a new output directory to preserve previous evidence")
    if args.output.resolve().is_relative_to(args.app):
        parser.error("keep the evidence directory outside the candidate app")
    args.output.mkdir(parents=True, mode=0o700)
    with tempfile.TemporaryDirectory() as temp:
        return run(args, Path(temp) / "Skink Gecko.app")


def run(args, snapshot):
    report = {
        "declared_package_revision": args.package_revision,
        "declared_agent_revision": args.agent_revision,
        "excluded": ["Live accounts", "Model downloads", "Release signing"],
        "status": "incomplete",
        "cases": {},
    }

    def save():
        temp = args.output / "report.tmp"
        temp.write_text(json.dumps(report, indent=2) + "\n")
        temp.replace(args.output / "report.json")

    save()
    with (args.output / "package.log").open("w") as log:
        # A subsequent build can replace the original app between journeys.
        copy = subprocess.run(["ditto", args.app, snapshot], stdout=log, stderr=subprocess.STDOUT)
        report["copy_exit"] = copy.returncode
        if not copy.returncode:
            args.app = snapshot
            check = subprocess.run(
                [Path(__file__).with_name("check.sh"), snapshot],
                stdout=log, stderr=subprocess.STDOUT,
            )
            report["package_exit"] = check.returncode
    if copy.returncode or report["package_exit"]:
        report["status"] = "failed"
        save()
        print("Package check failed. See", args.output / "package.log")
        return 1

    resources = args.app / "Contents/Resources"
    report["agent_sha256"] = digest(resources / "bin/skink-agent")
    report["browser_omni_sha256"] = digest(resources / "browser/omni.ja")
    save()
    for name in CASES | NEW_UI_CASES:
        case = journey(args, name)
        report["cases"][name] = case
        save()
        print(case["status"], name, case["journey"], flush=True)

    passed = all(case["status"] == "passed" for case in report["cases"].values())
    report["status"] = "passed" if passed else "failed"
    save()
    print("Review screenshots listed in", args.output / "report.json")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
