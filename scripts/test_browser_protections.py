"""Observe browser protections on a packaged app (run with ./mach python)."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import time

from app_place import folder
from marionette_driver import errors
from marionette_driver.marionette import Marionette


@contextmanager
def browser(root, app, kind):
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
        "network.proxy.http_port": 9,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": 9,
    }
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
                        if m.execute_script("""
                            return document.readyState === 'complete' &&
                                document.documentElement.getAttribute('windowtype') === arguments[0];
                        """, script_args=[expected]):
                            print(f"{kind}: window ready in {time.monotonic() - start:.2f}s", flush=True)
                            yield m
                            return
                    except errors.NoSuchWindowException:
                        continue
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


STATE = """
const { RemoteSecuritySettings: security } = ChromeUtils.importESModule(
  'moz-src:///security/manager/ssl/RemoteSecuritySettings.sys.mjs');
const { SafeBrowsing } = ChromeUtils.importESModule('resource://gre/modules/SafeBrowsing.sys.mjs');
const { Blocklist } = ChromeUtils.importESModule('resource://gre/modules/Blocklist.sys.mjs');
const list = Cc['@mozilla.org/url-classifier/listmanager;1'].getService(Ci.nsIUrlListManager);
const tables = Services.prefs.getStringPref('browser.safebrowsing.provider.mozilla.lists').split(',').filter(Boolean);
return {
  windows: Array.from(Services.wm.getEnumerator(null), win => win.document.documentElement.getAttribute('windowtype')),
  oneCRL: !!security.OneCRLBlocklistClient,
  classifier: SafeBrowsing.initialized,
  addons: !!Blocklist.ExtensionBlocklist?._initialized,
  mozilla: tables.filter(table => !!list.getUpdateUrl(table)),
  missing: tables.filter(table => !list.getUpdateUrl(table)),
  googleKey: !!SafeBrowsing.checkGoogleSafeBrowsingKey('google4'),
};
"""


def check_startup(m, kind):
    deadline = time.monotonic() + 15
    while True:
        state = m.execute_script(STATE)
        if all(state[k] for k in ("oneCRL", "classifier", "addons", "mozilla")) and not state["missing"]:
            break
        if time.monotonic() >= deadline:
            break
        time.sleep(0.25)
    print(kind, state, flush=True)
    if kind != "firefox" and "navigator:browser" in state["windows"]:
        raise RuntimeError("A tabbed window started during the Skink-only check")
    return all(state[k] for k in ("oneCRL", "classifier", "addons", "mozilla")) and not state["missing"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("kind", choices=("legacy", "next", "firefox"))
    args = parser.parse_args()
    with folder() as path:
        root = Path(path)
        app = root / args.app.name
        subprocess.run(["ditto", args.app, app], check=True, timeout=45)
        with browser(root, app, args.kind) as m:
            assert check_startup(m, args.kind), "Browser protections did not start on their own"


if __name__ == "__main__":
    main()
