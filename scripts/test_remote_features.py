"""Run with ./mach python against a packaged macOS app (not an installed profile).

--defaults-from loads a branding pref file into a disposable app copy, without
rebuilding. --labs-policy supplies Firefox's equivalent Labs gate for that probe
only; omit both options when checking a new package.
"""

import argparse
import json
import os
import shutil
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path

from app_place import folder
from marionette_driver import errors
from marionette_driver.marionette import Marionette


@contextmanager
def browser(root, app, *, offline=True):
    profile = root / "profile"
    profile.mkdir(exist_ok=True)
    port_file = profile / "MarionetteActivePort"
    port_file.unlink(missing_ok=True)
    prefs = {
        "marionette.port": 0,
        # The recommended automation prefs turn off Remote Settings and system
        # add-on updates; neither would be a valid baseline for this check.
        "remote.prefs.recommended": False,
        "skink.goose.dataRoot": str(root / "agent-data"),
        "skink.goose.path": str(root / "missing-agent"),
        "skink.update.enabled": False,
    }
    if offline:
        prefs.update({"network.proxy.type": 1, "network.proxy.http": "127.0.0.1",
                      "network.proxy.http_port": 9, "network.proxy.ssl": "127.0.0.1",
                      "network.proxy.ssl_port": 9})
    (profile / "user.js").write_text("".join(
        f'user_pref("{key}", {json.dumps(value)});\n' for key, value in prefs.items()
    ))
    env = {key: os.environ[key] for key in ("HOME", "PATH", "TMPDIR") if key in os.environ}
    env.update(MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", MOZ_CRASHREPORTER_DISABLE="1")
    with (root / "browser.log").open("ab") as log:
        proc = subprocess.Popen([app / "Contents/MacOS/skink", "--headless", "--marionette",
                                 "--profile", profile, "--no-remote"], env=env,
                                stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 30
            while not (port_file.exists() and port_file.read_text().isdigit()):
                if proc.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError(f"No Marionette port (process exit: {proc.poll()})")
                time.sleep(0.1)
            m = Marionette(host="127.0.0.1", port=int(port_file.read_text()), socket_timeout=30)
            m.start_session(capabilities={"moz:windowless": True})
            m.set_context(m.CONTEXT_CHROME)
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                for handle in m.chrome_window_handles:
                    try:
                        m.switch_to_window(handle)
                        if m.execute_script("return document.documentElement?.getAttribute('windowtype')") == "skink:app":
                            break
                    except errors.NoSuchWindowException:
                        continue
                else:
                    time.sleep(0.1)
                    continue
                break
            else:
                raise RuntimeError("No skink:app window appeared")
            yield m
            m.execute_script("Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit))")
            proc.wait(timeout=15)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


STATE = r"""
const [slug, seed, done] = arguments;
(async () => {
  const { ExperimentAPI: api } = ChromeUtils.importESModule("resource://nimbus/ExperimentAPI.sys.mjs");
  await api.init();
  const loader = api._rsLoader;
  let fetched = null;
  let recipeResult = null;
  if (seed) {
    const clients = loader.remoteSettingsClients;
    const recipe = {
      id: slug, slug, schemaVersion: "1.7.0", appName: "firefox_desktop",
      appId: "firefox-desktop", application: "firefox-desktop", channel: "release",
      isEnrollmentPaused: false, isRollout: true, isFirefoxLabsOptIn: false,
      userFacingName: "Local test rollout", userFacingDescription: "Test data only",
      startDate: null, endDate: null, proposedEnrollment: 7, referenceBranch: "control",
      featureIds: ["nimbus-qa-1"], targeting: "true",
      bucketConfig: { randomizationUnit: "normandy_id", namespace: slug,
                      start: 0, count: 10000, total: 10000 },
      branches: [{ slug: "control", ratio: 1,
                   features: [{featureId: "nimbus-qa-1", value: {value: slug}}] }],
    };
    for (const [key, client] of Object.entries(clients)) {
      // Seed the local cache as Firefox's Nimbus mochitests do. Only the two
      // recipe clients are exempted from signatures, never security clients.
      client.verifySignature = false;
      await client.db.importChanges({}, Date.now(), key === "experiments" ? [recipe] : [], {clear: true});
    }
    fetched = (await loader.getRecipesFromAllCollections({trigger: "local-test"}))?.some(r => r.slug === slug);
    const onRecipe = api.manager.onRecipe;
    api.manager.onRecipe = function(candidate, source, result) {
      if (candidate.slug === slug) {
        recipeResult = result;
      }
      return onRecipe.call(this, candidate, source, result);
    };
    try {
      await loader.updateRecipes("local-test");
    } finally {
      delete api.manager.onRecipe;
    }
  }
  done({
    active: api.manager.store.get(slug)?.active ?? false,
    fetched, recipeResult, loader: loader._enabled,
    normandy: Services.prefs.getBoolPref("app.normandy.enabled"),
    systemAddonUpdates: Services.prefs.getBoolPref("extensions.systemAddon.update.enabled"),
    remoteRenderer: Services.prefs.getBoolPref("browser.newtabpage.activity-stream.remote-renderer.enabled", false),
    remoteMessages: ["message-groups", "cfr", "messaging-experiments"].some(id => JSON.parse(
      Services.prefs.getStringPref(`browser.newtabpage.activity-stream.asrouter.providers.${id}`)
    ).enabled),
    rollout: api.rolloutsEnabled, studies: api.studiesEnabled, labs: api.labsEnabled,
    value: Services.prefs.getStringPref("nimbus.qa.pref-1"),
  });
})().catch(e => done({error: String(e), stack: e.stack}));
"""


def state(m, slug, seed=False):
    value = m.execute_async_script(STATE, script_args=[slug, seed])
    print(slug, value, flush=True)
    assert "error" not in value, value
    return value


SYNC = r"""
const done = arguments[0];
(async () => {
  const { PrefsEngine } = ChromeUtils.importESModule("resource://services-sync/engines/prefs.sys.mjs");
  const store = new PrefsEngine.prototype._storeObj("prefs", {});
  const prefix = "services.sync.prefs.sync.";
  const prefs = ["nimbus.rollouts.enabled", "app.shield.optoutstudies.enabled"];
  // Firefox Sync processes incoming control prefs before the prefs they govern.
  await store._setAllPrefs(Object.fromEntries(prefs.flatMap(p => [[prefix + p, true], [p, true]])));
  done(Object.fromEntries(prefs.flatMap(p => [p, prefix + p]).map(p => [p, Services.prefs.getBoolPref(p)])));
})().catch(e => done({error: String(e), stack: e.stack}));
"""

FEEDS = r"""
const done = arguments[0];
(async () => {
  const { RemoteSettings } = ChromeUtils.importESModule("resource://services-settings/remote-settings.sys.mjs");
  const { RemoteSecuritySettings } = ChromeUtils.importESModule("resource://gre/modules/RemoteSecuritySettings.sys.mjs");
  const clients = [RemoteSecuritySettings.init().OneCRLBlocklistClient,
    RemoteSettings("addons-bloomfilters", {bucketName: "blocklists"}),
    RemoteSettings("tracking-protection-lists"),
    RemoteSettings("webcompat-interventions")];
  done(await Promise.all(clients.map(async client => {
    try {
      // Fetch from the real service in this isolated profile; no fixtures or
      // server/signature overrides for these collections.
      await client.db.clear();
      await client.sync({loadDump: false});
      return [client.identifier, await client.db.getLastModified()];
    } catch (e) {
      return [client.identifier, String(e)];
    }
  })));
})().catch(e => done({error: String(e), stack: e.stack}));
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("--defaults-from", type=Path)
    parser.add_argument("--labs-policy", action="store_true")
    parser.add_argument("--expect-rollout", action="store_true", help="positive control on an older build")
    parser.add_argument("--upgrade-from", type=Path, help="enroll on this older app first, then reopen the same profile")
    parser.add_argument("--live-security-check", action="store_true", help="fetch security and site fixes from Mozilla")
    args = parser.parse_args()
    slug = "test-skink-local-rollout"
    with folder() as path:
        root = Path(path)
        app = root / "Skink Gecko.app"
        if args.upgrade_from:
            with folder() as old_path:
                old_app = Path(old_path) / app.name
                subprocess.run(["ditto", args.upgrade_from, old_app], check=True)
                with browser(root, old_app) as m:
                    result = state(m, slug, seed=True)
                    assert result["active"] and result["value"] == slug, result
        subprocess.run(["ditto", args.app, app], check=True)
        resources = app / "Contents/Resources"
        if args.defaults_from:
            defaults = resources / "browser/defaults/preferences"
            defaults.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(args.defaults_from, defaults / "skink-test.js")
        if args.labs_policy:
            policy = resources / "distribution/policies.json"
            policy.parent.mkdir(exist_ok=True)
            policy.write_text(json.dumps({"policies": {"UserMessaging": {"FirefoxLabs": False}}}))
        with browser(root, app, offline=not args.live_security_check) as m:
            if args.upgrade_from:
                prior = state(m, slug)
                assert not prior["active"] and prior["value"] == "default", prior
            result = state(m, slug + ("-new" if args.upgrade_from else ""), seed=True)
            if args.expect_rollout:
                assert result["active"] and result["value"] == slug, result
            else:
                assert result["fetched"] and not result["active"] and result["value"] == "default", result
                assert not any(result[key] for key in ("rollout", "studies", "labs", "loader", "normandy",
                                                       "systemAddonUpdates", "remoteRenderer", "remoteMessages")), result
                incoming = m.execute_async_script(SYNC)
                print("after incoming Sync prefs", incoming, flush=True)
                assert len(incoming) == 4 and all(value is False for value in incoming.values()), incoming
            if args.live_security_check:
                feeds = m.execute_async_script(FEEDS)
                print("Remote Settings sync", feeds, flush=True)
                assert isinstance(feeds, list) and all(isinstance(timestamp, int) and timestamp > 0
                                                       for _, timestamp in feeds), feeds


if __name__ == "__main__":
    main()
