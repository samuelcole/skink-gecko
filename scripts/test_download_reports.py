"""Check that a packaged macOS app doesn't report downloads to Google (run with ./mach python).

A local page downloads a made-up .dmg and .pdf, the kinds Firefox reports. The
report's address points at a local stand-in, and every other address at a proxy
that forwards nothing, so nothing can reach Google.
"""

import argparse
import json
import subprocess
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from app_place import folder
from test_remote_features import browser

SETTING = "browser.safebrowsing.downloads.remote.enabled"
ADDRESS = "browser.safebrowsing.downloads.remote.url"
FILES = {"report-demo.dmg": b"made-up disk image " * 50, "notes-demo.pdf": b"%PDF-1.4 made-up notes " * 50}


@contextmanager
def server():
    reports, outside = [], set()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, body=b"", **headers):
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name.replace("_", "-"), value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_CONNECT(self):
            outside.add(self.path)  # Never forwarded.
            self.reply(502)

        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
            if self.path == "/report":
                reports.append(body)
                self.reply(400)
            else:
                outside.add(self.path)
                self.reply(502)

        def do_GET(self):
            name = self.path.removeprefix("/files/")
            if self.path.startswith("/page/"):
                name = self.path.removeprefix("/page/")
                self.reply(200, f"<!doctype html><title>Files</title><a href='/files/{name}'>{name}</a>"
                           "<script>onload = () => document.querySelector('a').click()</script>".encode(),
                           Content_Type="text/html")
            elif name in FILES:
                self.reply(200, FILES[name], Content_Type="application/octet-stream",
                           Content_Disposition=f"attachment; filename={name}")
            else:
                if self.path.startswith("http"):
                    outside.add(self.path)
                self.reply(404)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as httpd:
        thread = Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            yield httpd.server_port, reports, outside
        finally:
            httpd.shutdown()
            thread.join(timeout=5)


DOWNLOADS = """
const done = arguments[0];
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
Downloads.getList(Downloads.ALL).then(list => list.getAll()).then(all => done(all.map(d => ({
  url: d.source.url, path: d.target.path, succeeded: d.succeeded, error: d.error && String(d.error),
})))).catch(e => done([{url: "", error: String(e)}]));
"""


def download(m, port, name):
    m.execute_script("window.skinkPaneHost.open(arguments[0], {window: true});",
                     script_args=[f"http://127.0.0.1:{port}/page/{name}"])
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        # A download succeeds only after Firefox has finished checking it.
        found = [d for d in m.execute_async_script(DOWNLOADS) if d["url"].endswith("/files/" + name)]
        assert not any(d["error"] for d in found), found
        if found and found[0]["succeeded"]:
            assert Path(found[0]["path"]).read_bytes() == FILES[name], f"{name} arrived changed"
            return
        time.sleep(0.2)
    raise AssertionError(f"{name} didn't finish: {found}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    how = parser.add_mutually_exclusive_group()
    how.add_argument("--expect-reports", action="store_true", help="positive control on an older build")
    how.add_argument("--turn-off", action="store_true", help="change the setting in the profile, for an older build")
    args = parser.parse_args()
    with folder() as path, server() as (port, reports, outside):
        root = Path(path)
        saved = root / "saved"
        saved.mkdir()
        app = root / "Skink Gecko.app"
        subprocess.run(["ditto", args.app, app], check=True, timeout=60)
        prefs = {
            ADDRESS: f"http://127.0.0.1:{port}/report",
            "network.proxy.http_port": port,
            "network.proxy.ssl_port": port,
            # Otherwise Firefox retries some refused requests without the proxy.
            "network.proxy.allow_bypass": False,
            "network.proxy.failover_direct": False,
            "browser.download.folderList": 2,
            "browser.download.dir": str(saved),
        }
        if args.turn_off:
            prefs[SETTING] = False
        with browser(root, app, extra_prefs=prefs) as m:
            shipped, now, build = m.execute_script("""
              return [Services.prefs.getDefaultBranch("").getBoolPref(arguments[0]),
                      Services.prefs.getBoolPref(arguments[0]), Services.appinfo.appBuildID];
            """, script_args=[SETTING])
            print(json.dumps({"build": build, "shipped setting": shipped, "setting now": now}), flush=True)
            sent = {}
            for name in FILES:
                before = len(reports)
                download(m, port, name)
                sent[name] = len(reports) - before
                print(f"{name}: arrived whole, {sent[name]} report(s)", flush=True)
        print("other addresses tried (none forwarded):", sorted(outside), flush=True)
        assert not any("google" in address for address in outside), outside
        if args.expect_reports:
            assert all(sent.values()), f"The stand-in missed a report: {sent}"
            assert all(name.encode() in b"".join(reports) for name in FILES), reports
        else:
            assert not reports, f"Downloads were reported: {sent}"
            assert args.turn_off or shipped is False, "The app ships with the reports on"
    print("PASS", flush=True)


if __name__ == "__main__":
    main()
