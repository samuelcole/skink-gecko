"""Probe the exact installed preview under the throwaway user's default Skink root."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent / 'deps'))
from marionette_driver.marionette import Marionette

# Subprocess is frozen. Instrument its Windows implementation in memory, before
# opening the shipped window, and don't change how the agent starts except stderr.
INSTALL_PROBE = r'''
const {getSubprocessImplForTest} = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
const {paths} = ChromeUtils.importESModule("resource:///actors/SkinkUIParent.sys.mjs");
const {openSkinkWindow} = ChromeUtils.importESModule("moz-src:///browser/components/BrowserContentHandler.sys.mjs");
const {testRoot, dir} = paths();
if (testRoot || Services.env.exists("SKINK_AGENT_SERVICE_DIR") || dir.toLowerCase() !== arguments[0].toLowerCase()) {
  throw new Error("Skink is not using the standard user's LocalAppData");
}
const impl = getSubprocessImplForTest();
const attempts = window.skinkStartupProbe = [];
const seen = [];
const isAgent = command => /\\bin\\skink-agent\.exe$/i.test(command);
const probeExecutable = impl.isExecutableFile;
impl.isExecutableFile = async function(command) {
  if (!isAgent(command)) return probeExecutable.call(this, command);
  const receipt = {spawn: "checking executable", exit: null, stderr: "", otherStderr: false};
  attempts.push(receipt);
  try {
    const exists = await probeExecutable.call(this, command);
    if (exists) seen.push(receipt);
    else receipt.spawn = "not an executable file";
    return exists;
  } catch (error) {
    receipt.spawn = "executable check rejected";
    receipt.code = error.errorCode ?? error.result ?? null;
    throw error;
  }
};
const call = impl.call;
impl.call = async function(options) {
  if (!isAgent(options.command)) return call.call(this, options);
  const receipt = seen.shift();
  receipt.mode = options.arguments.includes("--setup") ? "setup" : "agent";
  receipt.realStore = options.arguments.at(-1).toLowerCase() === PathUtils.join(dir, "native").toLowerCase();
  receipt.spawn = "creating process";
  let proc;
  try {
    proc = await call.call(this, {...options, stderr: "pipe"});
  } catch (error) {
    // Keep only Mozilla's stable descriptions and numeric codes, not paths.
    receipt.spawn = String(error.message).match(/^Failed to (?:create process|set job limits|set IOCP|attach process to job object)(?:: 0x[0-9a-f]+)?/i)?.[0]
      ?? "process creation rejected";
    receipt.code = error.errorCode ?? error.result ?? null;
    throw error;
  }
  receipt.spawn = "started";
  proc.wait().then(({exitCode}) => { receipt.exit = exitCode; }, () => { receipt.waitFailed = true; });
  void (async () => {
    // Drain the pipe, retaining at most 512 characters for exact-message
    // matching. Never publish opaque stderr or untrusted process output.
    let prefix = "";
    for (let chunk; (chunk = await proc.stderr.readString());) {
      prefix = (prefix + chunk.slice(0, 512)).slice(0, 512);
      receipt.stderr = prefix.split(/\r?\n/).filter(line => [
        "Skink agent startup failed", "Another skink-agent is using this store",
      ].includes(line)).join("\n");
      receipt.otherStderr = prefix.split(/\r?\n/).some(line => line && !receipt.stderr.split("\n").includes(line));
    }
  })().catch(() => { receipt.stderrReadFailed = true; });
  return proc;
};
Services.prefs.clearUserPref("skink.app.enabled");
openSkinkWindow();
'''


class ProbeFailure(Exception):
    pass


def wait_for(check, seconds, failure):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if value := check():
            return value
        time.sleep(0.15)
    raise ProbeFailure(failure)


def probe(instrumented, executable, root, env, expected, output):
    name = 'instrumented' if instrumented else 'cold'
    profile = root / name
    profile.mkdir()
    prefs = {'marionette.port': 0, 'toolkit.crashreporter.enabled': False,
             'network.proxy.type': 1, 'network.proxy.ssl': '127.0.0.1',
             'network.proxy.ssl_port': 9}
    if instrumented:
        # Get a chrome context to set the probe up before Skink opens. Clear
        # this pref before invoking the normal Skink window-opening function.
        prefs['skink.app.enabled'] = False
    (profile / 'user.js').write_text(''.join(
        f'user_pref({json.dumps(key)}, {json.dumps(value)});\n' for key, value in prefs.items()),
        encoding='utf-8')
    report = {'phase': 'not started'}
    proc = m = None
    try:
        proc = subprocess.Popen([executable, '--marionette', '--profile', profile,
                                 '--no-remote', '--wait-for-browser'], env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        port_file = profile / 'MarionetteActivePort'

        def port():
            if proc.poll() is not None:
                raise ProbeFailure('app exited before Marionette was ready')
            try:
                text = port_file.read_text().strip()
                return int(text) if text.isdigit() else None
            except FileNotFoundError:
                return None

        m = Marionette(host='127.0.0.1', port=wait_for(port, 30, 'Marionette did not start'), socket_timeout=20)
        m.start_session(capabilities={'moz:windowless': True})
        m.set_context(m.CONTEXT_CHROME)
        if instrumented:
            m.execute_script(INSTALL_PROBE, script_args=[str(expected)])

        def state():
            for handle in m.chrome_window_handles:
                m.switch_to_window(handle)
                now = m.execute_script('''
                    if (document.documentElement?.getAttribute('windowtype') !== 'skink:app') return null;
                    const {paths} = ChromeUtils.importESModule('resource:///actors/SkinkUIParent.sys.mjs');
                    const {testRoot, dir} = paths();
                    return {phase: document.querySelector('[data-testid=agent-status]')?.dataset.state ?? null,
                      normalRoot: !testRoot && !Services.env.exists('SKINK_AGENT_SERVICE_DIR')
                        && dir.toLowerCase() === arguments[0].toLowerCase()};
                ''', script_args=[str(expected)])
                if now is not None:
                    report.update(now)
                    if now['phase'] in ('ready', 'unavailable', 'closed'):
                        return now
            return None

        wait_for(state, 30, 'Skink did not settle')
    except ProbeFailure as error:
        report['failure'] = str(error)
    except OSError as error:
        report['failure'] = type(error).__name__
        report['winerror'] = getattr(error, 'winerror', None)
    except Exception as error:
        # Marionette exceptions can contain source snippets and machine paths.
        report['failure'] = type(error).__name__
    finally:
        try:
            if m is not None and instrumented:
                # A failure may kill the child just after stdout ends.
                if report['phase'] != 'ready':
                    time.sleep(1)
                for handle in m.chrome_window_handles:
                    m.switch_to_window(handle)
                    attempts = m.execute_script('return window.skinkStartupProbe ?? null;')
                    if attempts is not None:
                        report['agent'] = attempts
                        break
        except Exception:
            report['diagnosticReadFailed'] = True
        try:
            if m is not None:
                m.execute_script('Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);')
        except Exception:
            pass  # The connection can close before the quit reply.
        if proc is not None:
            report['appExitBeforeCleanup'] = proc.poll()
            try:
                proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                subprocess.run(['taskkill.exe', '/T', '/F', '/PID', str(proc.pid)],
                               env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=8, check=False)
        report['workspace'] = (expected / 'workspace').is_dir()
        report['nativeLock'] = (expected / 'native' / 'chats.json.lock').is_file()
        (output / f'{name}.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    return (report['phase'] == 'ready' and report.get('normalRoot') and report['workspace']
            and report['nativeLock'] and (not instrumented or any(
                a.get('mode') == 'agent' and a.get('realStore') and a['spawn'] == 'started'
                for a in report.get('agent', []))))


def main():
    home, local, roaming, output = map(Path, sys.argv[1:])
    system = Path(os.environ['SystemRoot'])
    program_files = Path(os.environ['ProgramFiles'])
    executable = program_files / 'Skink Gecko' / 'skink.exe'
    # No runner credentials or service overrides; preserve the standard user's
    # real home known folders. Browser startup itself supplies the agent env.
    with tempfile.TemporaryDirectory(prefix='SkinkCheck-', dir=local) as temp:
        root = Path(temp)
        env = {'SystemRoot': str(system), 'PATH': str(system / 'System32'),
               'COMSPEC': str(system / 'System32' / 'cmd.exe'),
               'ProgramFiles': str(program_files), 'USERPROFILE': str(home),
               'LOCALAPPDATA': str(local), 'APPDATA': str(roaming),
               'TEMP': temp, 'TMP': temp, 'MOZ_HEADLESS': '1',
               'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS': '1', 'MOZ_CRASHREPORTER_DISABLE': '1'}
        expected = local / 'Skink'
        cold = probe(False, executable, root, env, expected, output)
        traced = probe(True, executable, root, env, expected, output)
    return 0 if cold and traced else 1


if __name__ == '__main__':
    sys.exit(main())
