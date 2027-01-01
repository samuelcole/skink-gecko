"""Observe browser protections on a packaged app (run with ./mach python)."""

import argparse
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
from threading import Thread
import time
from urllib.parse import urlsplit

from app_place import folder
from marionette_driver import errors
from marionette_driver.marionette import Marionette


TRACKER = "tracker.skink.test/marker.js"
HARMFUL = "harmful.skink.test/"
TRACKER_TABLE = "test-skink-track-simple"
HARMFUL_TABLE = "test-skink-harmful-simple"


@contextmanager
def proxy():
    destinations = set()
    fixture_requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, body, content_type="text/plain"):
            body = body.encode()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_CONNECT(self):
            # Record only the destination. Never tunnel to the real network.
            destinations.add(self.path.partition(":")[0])
            self.send_error(502)

        def do_POST(self):
            if self.path == "/update":
                fixture_requests.append("update")
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                update = "n:3600\n"
                for table, uri in ((TRACKER_TABLE, TRACKER), (HARMFUL_TABLE, HARMFUL)):
                    update += f"i:{table}\na:1:32:{len(uri)}\n{uri}\n"
                self.reply(update)
            else:
                self.do_GET()

        def do_GET(self):
            url = urlsplit(self.path)
            # The page and tracker must have different registrable domains.
            if url.hostname == "page.skink-page.test":
                self.reply("""<!doctype html><title>waiting</title>
                    <script src='http://tracker.skink.test/control.js'></script>
                    <script src='http://tracker.skink.test/marker.js'
                      onerror='document.title = window.control ? "tracker blocked" : "no control"'></script>
                """, "text/html")
            elif url.hostname in {"tracker.skink.test", "harmful.skink.test"}:
                fixture_requests.append(url.hostname + url.path)
                self.reply("window.control = true;", "application/javascript")
            else:
                if url.hostname:
                    destinations.add(url.hostname)
                self.send_error(502)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port, destinations, fixture_requests
        finally:
            server.shutdown()
            thread.join(timeout=5)


@contextmanager
def browser(root, app, kind, proxy_port, fixtures):
    profile = root / "profile"
    profile.mkdir(exist_ok=True)
    port_file = profile / "MarionetteActivePort"
    port_file.unlink(missing_ok=True)
    prefs = {
        "marionette.port": 0,
        "remote.prefs.recommended": False,
        "skink.app.enabled": kind != "firefox",
        "skink.ui.next": kind == "next",
        "skink.goose.dataRoot": str(root / "agent-data"),
        "skink.goose.path": str(root / "missing-agent"),
        "skink.update.enabled": False,
        "network.proxy.type": 1,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": proxy_port,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": proxy_port,
    }
    if fixtures:
        prefs.update({
            "browser.safebrowsing.provider.mozilla.lists": f"{TRACKER_TABLE},{HARMFUL_TABLE}",
            "browser.safebrowsing.provider.mozilla.updateURL": f"http://127.0.0.1:{proxy_port}/update",
            "browser.safebrowsing.provider.mozilla.nextupdatetime": "1",
            "browser.safebrowsing.malware.enabled": True,
            "privacy.trackingprotection.enabled": True,
            "urlclassifier.trackingTable": TRACKER_TABLE,
            "urlclassifier.malwareTable": HARMFUL_TABLE,
        })
    (profile / "user.js").write_text("".join(
        f'user_pref("{key}", {json.dumps(value)});\n' for key, value in prefs.items()
    ))
    env = {key: os.environ[key] for key in ("HOME", "PATH", "TMPDIR") if key in os.environ}
    env.update(MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", MOZ_CRASHREPORTER_DISABLE="1")
    with (root / "browser.log").open("wb") as log:
        start = time.monotonic()
        proc = subprocess.Popen([app / "Contents/MacOS/skink", "--headless", "--marionette",
                                 "--profile", profile, "--no-remote"], env=env,
                                stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = start + 40
            while not (port_file.exists() and port_file.read_text().isdigit()):
                if proc.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError(f"No Marionette port (process exit: {proc.poll()})")
                time.sleep(0.1)
            m = Marionette(host="127.0.0.1", port=int(port_file.read_text()), socket_timeout=25)
            m.start_session(capabilities={"moz:windowless": True})
            m.set_context(m.CONTEXT_CHROME)
            expected = "navigator:browser" if kind == "firefox" else "skink:app"
            while time.monotonic() < deadline:
                for handle in m.chrome_window_handles:
                    try:
                        m.switch_to_window(handle)
                        ready = m.execute_script("""
                            return document.readyState === 'complete' &&
                                document.documentElement.getAttribute('windowtype') === arguments[0];
                        """, script_args=[expected])
                    except errors.NoSuchWindowException:
                        continue
                    if ready:
                        print(f"{kind}: window ready in {time.monotonic() - start:.2f}s", flush=True)
                        yield m
                        m.execute_script("""
                          Services.tm.dispatchToMainThread(() =>
                            Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit));
                        """)
                        proc.wait(timeout=15)
                        return
                time.sleep(0.1)
            raise RuntimeError(f"No complete {expected} window appeared")
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)


STATE = r"""
const { RemoteSecuritySettings: security } = ChromeUtils.importESModule(
  'moz-src:///security/manager/ssl/RemoteSecuritySettings.sys.mjs');
const { SafeBrowsing } = ChromeUtils.importESModule('resource://gre/modules/SafeBrowsing.sys.mjs');
const { Blocklist } = ChromeUtils.importESModule('resource://gre/modules/Blocklist.sys.mjs');
const list = Cc['@mozilla.org/url-classifier/listmanager;1'].getService(Ci.nsIUrlListManager);
const db = Cc['@mozilla.org/url-classifier/dbservice;1'].getService(Ci.nsIUrlClassifierDBService);
const tables = Services.prefs.getStringPref('browser.safebrowsing.provider.mozilla.lists').split(',').filter(Boolean);
const done = arguments[0];
db.getTables(rows => done({
  windows: Array.from(Services.wm.getEnumerator(null), win => win.document.documentElement.getAttribute('windowtype')),
  oneCRL: !!security.OneCRLBlocklistClient,
  classifier: SafeBrowsing.initialized,
  addons: !!Blocklist.ExtensionBlocklist?._initialized,
  mozilla: tables.filter(table => !!list.getUpdateUrl(table)),
  installed: rows.split('\n').filter(Boolean).map(row => row.split(';')[0]),
  googleKey: !!SafeBrowsing.checkGoogleSafeBrowsingKey('google5'),
}));
"""


def check_startup(m, kind, fixtures):
    expected_tables = {TRACKER_TABLE, HARMFUL_TABLE} if fixtures else {
        "ads-track-digest256", "base-cryptomining-track-digest256", "harmful-addon-block-digest256",
    }

    def ready(state):
        return (all(state[k] for k in ("oneCRL", "classifier", "addons"))
                and expected_tables <= set(state["mozilla"])
                and expected_tables <= set(state["installed"]))

    deadline = time.monotonic() + 20
    while True:
        state = m.execute_async_script(STATE)
        if ready(state):
            break
        if time.monotonic() >= deadline:
            break
        time.sleep(0.25)
    print(kind, state, flush=True)
    if kind != "firefox" and "navigator:browser" in state["windows"]:
        raise RuntimeError("A tabbed window started during the Skink-only check")
    return ready(state)


CERT = """
const [root, leaf, done] = arguments;
(async () => {
  const { RemoteSecuritySettings } = ChromeUtils.importESModule(
    'moz-src:///security/manager/ssl/RemoteSecuritySettings.sys.mjs');
  const certs = Cc['@mozilla.org/security/x509certdb;1'].getService(Ci.nsIX509CertDB);
  certs.addCertFromBase64(root, 'CT,,');
  const cert = certs.constructX509FromBase64(leaf);
  const verify = () => new Promise(resolve => certs.asyncVerifyCertAtTime(
    cert, Ci.nsIX509CertDB.verifyUsageTLSServer, Ci.nsIX509CertDB.FLAG_LOCAL_ONLY,
    null, Date.UTC(2025, 6, 1) / 1000, [], error => resolve(error)
  ));
  const before = await verify();
  const client = RemoteSecuritySettings.OneCRLBlocklistClient;
  if (client) {
    // Use the normal event handler, with the fixture issuer and serial from
    // Gecko's test_cert_storage.js. Don't initialize the service in the test.
    const created = [{issuerName: 'MBIxEDAOBgNVBAMMB1Rlc3QgQ0E=', serialNumber: 'Kg=='}];
    await client.emit('sync', {data: {current: created, created, updated: [], deleted: []}});
  }
  done({before, after: await verify(), revoked: Ci.nsINSSErrorsService.NSS_SEC_ERROR_BASE + 12});
})().catch(error => done({error: String(error)}));
"""


def check_fixtures(m, requests, screenshot):
    fixtures = Path("security/manager/ssl/tests/unit")  # run from the pinned Gecko tools tree

    def pem(name):
        return "".join(line for line in (fixtures / name).read_text().splitlines()
                       if not line.startswith("-----"))

    cert = m.execute_async_script(CERT, script_args=[pem("bad_certs/test-ca.pem"),
                                pem("test_onecrl/ee-revoked-by-revocations-txt.pem")])
    print("certificate", cert, flush=True)
    assert cert.get("before") == 0 and cert.get("after") == cert["revoked"], cert
    assert "update" in requests, requests

    def navigate(url, condition):
        m.execute_script("window.skinkPaneHost.open(arguments[0], {window: true});", script_args=[url])
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            pages = m.execute_script("""
              return [...document.querySelectorAll('browser[remote]')].map(browser => [
                browser.browsingContext?.currentWindowGlobal?.documentURI?.spec,
                browser.contentTitle
              ]);
            """)
            if any(condition(uri or "", title or "") for uri, title in pages):
                return
            time.sleep(0.2)
        raise AssertionError(f"{url}: {pages}; requests: {requests}")

    navigate("http://page.skink-page.test/", lambda uri, title: title == "tracker blocked")
    navigate("http://" + HARMFUL, lambda uri, title: uri.startswith("about:blocked?"))
    print("fixture requests", requests, flush=True)
    assert "tracker.skink.test/control.js" in requests
    assert TRACKER not in requests and HARMFUL not in requests
    if screenshot:
        screenshot.write_bytes(m.screenshot(format="binary"))


def check_alongside_firefox(m):
    result = m.execute_async_script("""
      const done = arguments[0];
      const { RemoteSecuritySettings } = ChromeUtils.importESModule(
        'moz-src:///security/manager/ssl/RemoteSecuritySettings.sys.mjs');
      const { Blocklist } = ChromeUtils.importESModule('resource://gre/modules/Blocklist.sys.mjs');
      const { SafeBrowsing } = ChromeUtils.importESModule('resource://gre/modules/SafeBrowsing.sys.mjs');
      const intermediates = RemoteSecuritySettings.IntermediatePreloadsClient;
      const crlite = RemoteSecuritySettings.CRLiteFiltersClient;
      const addons = Blocklist.ExtensionBlocklist;
      const topic = 'browser-startup-idle-tasks-finished';
      const observe = () => {
        Services.obs.removeObserver(observe, topic);
        done({intermediates: !!intermediates && intermediates === RemoteSecuritySettings.IntermediatePreloadsClient,
              crlite: !!crlite && crlite === RemoteSecuritySettings.CRLiteFiltersClient,
              addons: addons === Blocklist.ExtensionBlocklist && addons._initialized,
              classifier: SafeBrowsing.initialized,
              tabbed: !!Services.wm.getMostRecentWindow('navigator:browser')});
      };
      Services.obs.addObserver(observe, topic);
      Services.ww.openWindow(null, 'chrome://browser/content/browser.xhtml', '_blank',
        'chrome,dialog=no,all', null);
    """)
    print("after native tabbed startup", result, flush=True)
    assert all(result.values()), result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("kind", choices=("legacy", "next", "firefox"))
    parser.add_argument("--fixtures", action="store_true", help="serve test lists and pages locally")
    parser.add_argument("--screenshot", type=Path, help="save the local harmful-page interstitial")
    parser.add_argument("--mixed", action="store_true", help="open a tabbed window after checking Skink")
    parser.add_argument("--upgrade-from", type=Path, help="first create the profile in this older package")
    args = parser.parse_args()
    if args.kind == "firefox" and (args.fixtures or args.mixed or args.upgrade_from):
        parser.error("the Firefox control covers startup only")
    with folder() as path, proxy() as (port, destinations, requests):
        root = Path(path)
        app = root / args.app.name
        subprocess.run(["ditto", args.app, app], check=True, timeout=45)
        try:
            if args.upgrade_from:
                previous = root / "previous" / args.upgrade_from.name
                previous.parent.mkdir()
                subprocess.run(["ditto", args.upgrade_from, previous], check=True, timeout=45)
                with browser(root, previous, args.kind, port, fixtures=False) as m:
                    m.execute_script("Services.prefs.setStringPref('test.protections.upgrade', 'kept');")
            with browser(root, app, args.kind, port, args.fixtures) as m:
                if args.upgrade_from:
                    assert m.execute_script("return Services.prefs.getStringPref('test.protections.upgrade');") == "kept"
                started = check_startup(m, args.kind, args.fixtures)
                assert started, "Browser protections did not start on their own"
                if args.fixtures:
                    check_fixtures(m, requests, args.screenshot)
                if args.mixed:
                    check_alongside_firefox(m)
        finally:
            print("external destinations attempted (none forwarded)", sorted(destinations), flush=True)


if __name__ == "__main__":
    main()
