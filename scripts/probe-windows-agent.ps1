# Diagnose the installed Windows preview without using a Skink account or store.
[CmdletBinding()]
param([string]$App = "$env:ProgramFiles\Skink Gecko\skink.exe", [ValidateSet('A','B','C','D')][string]$Leg)
$CheckStdio = [bool]$Leg
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
$id = 0
$browser = $tcp = $wire = $null
$stage = 'installed app'
$local = [Environment]::GetFolderPath('LocalApplicationData')
if (-not $local) { throw 'LocalAppData is not available for this Windows user' }
$root = Join-Path $local ('skink-agent-probe-' + [guid]::NewGuid().ToString('N'))
$profile = Join-Path $root 'profile'
$store = Join-Path $root 'store'
$report = [ordered]@{ stage = $stage; transportError = $null; result = $null; cleaned = $false }

function Receive-Frame {
    $length = 0
    $digits = 0
    do {
        $byte = $wire.ReadByte()
        if ($byte -eq 58) { break }
        $digits++
        if ($byte -lt 48 -or $byte -gt 57 -or $digits -gt 6) { throw 'Invalid Marionette frame' }
        $length = 10 * $length + $byte - 48
    } while ($true)
    if (-not $digits -or $length -lt 1 -or $length -gt 262144) { throw 'Invalid Marionette frame length' }
    $bytes = [byte[]]::new($length)
    for ($offset = 0; $offset -lt $length; $offset += $count) {
        $count = $wire.Read($bytes, $offset, $length - $offset)
        if (-not $count) { throw 'Marionette closed the connection' }
    }
    # Windows PowerShell can enumerate a top-level JSON array. Wrap it to
    # preserve the protocol tuple and its null error slot.
    $wrapped = ConvertFrom-Json -InputObject ('{"frame":' + $utf8.GetString($bytes) + '}')
    return ,$wrapped.frame
}

function Send-Command([string]$Name, [hashtable]$Parameters) {
    $script:id++
    $json = ConvertTo-Json -InputObject @(0, $script:id, $Name, $Parameters) -Compress -Depth 10
    $payload = $utf8.GetBytes($json)
    $prefix = $utf8.GetBytes(('{0}:' -f $payload.Length))
    $wire.Write($prefix, 0, $prefix.Length)
    $wire.Write($payload, 0, $payload.Length)
    $response = Receive-Frame
    if ($response.Count -ne 4 -or $response[0] -ne 1 -or $response[1] -ne $script:id) { throw 'Unexpected Marionette response' }
    if ($null -ne $response[2]) { throw ('Marionette command rejected: ' + $response[2].error) }
    return ,$response[3]
}

$javascript = @'
const done = arguments[arguments.length - 1];
const root = arguments[0];
const report = {paths: null, workspace: null, memoryFlag: null, manifest: null, spawn: null,
  ready: null, firstLine: null, initialize: null, exitCode: null, stderr: "", otherStderr: false, timedOut: null};
const {setTimeout, clearTimeout} = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const limit = async (promise, stage, delay = 6000) => {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => { report.timedOut = stage; reject(new Error("timed out")); }, delay);
    })]);
  } finally { clearTimeout(timer); }
};
const label = error => ({name: error?.name ?? null, code: error?.errorCode ?? error?.result ?? null});
const spawnError = error => ({...label(error), text: String(error?.message).match(
  /^Failed to (?:create process|set job limits|set IOCP|attach process to job object)(?:: 0x[0-9a-f]+)?$/i)?.[0]
  ?? (String(error?.message).includes("does not exist, or is not executable") ? "installed agent is missing or not executable" : "other spawn error (details omitted)")});
let proc, drain;
(async () => {
  const {Subprocess} = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const {paths, agentEnvironment, modelPath, runtimeFolder} = ChromeUtils.importESModule("resource:///actors/SkinkUIParent.sys.mjs");
  const defaultRoot = PathUtils.join(Services.dirsvc.get("LocalAppData", Ci.nsIFile).path, "Skink");
  try {
    const real = paths();
    report.paths = {defaultLocalAppData: real.dir.toLowerCase() === defaultRoot.toLowerCase(),
      existingOverride: Services.env.exists("SKINK_AGENT_SERVICE_DIR"), testRootPref: !!real.testRoot};
  } catch (error) { report.paths = {error: label(error)}; return; }
  Services.env.set("SKINK_AGENT_SERVICE_DIR", root);
  const {home, dir, testRoot, cwd} = paths();
  if (testRoot || dir !== root || dir.toLowerCase() === defaultRoot.toLowerCase()) throw new Error("probe store not isolated");
  report.paths.throwaway = true;
  const native = PathUtils.join(dir, "native");
  const flag = PathUtils.join(native, "memory-enabled");
  try {
    await IOUtils.makeDirectory(native, {permissions: 0o700});
    await IOUtils.writeUTF8(flag, "1\n", {tmpPath: flag + ".tmp"});
    await IOUtils.setPermissions(flag, 0o600);
    report.memoryFlag = "written";
  } catch (error) { report.memoryFlag = {error: label(error)}; } // Same fallback as turnMemoryOn().
  try {
    await IOUtils.makeDirectory(cwd, {permissions: 0o700});
    report.workspace = "created";
  } catch (error) { report.workspace = {error: label(error)}; return; }
  const gre = Services.dirsvc.get("GreD", Ci.nsIFile).path;
  // Mirror build 31's local startAgent call from the new UI on a fresh profile.
  // No workdir is passed. The only extra option is the diagnostic stderr pipe.
  const environment = {...agentEnvironment(testRoot, home), SKINK_ONLINE_MEMORY: "1", SKINK_BACKGROUND_LOAD: "1"};
  try {
    const manifest = PathUtils.join(gre, "skink-memory.json");
    report.manifest = {present: await IOUtils.exists(manifest), validDigest: false};
    if (report.manifest.present) {
      const {sha256} = await IOUtils.readJSON(manifest);
      report.manifest.validDigest = /^[a-f0-9]{64}$/.test(sha256);
      if (report.manifest.validDigest) environment.SKINK_MEMORY_RUNTIME = PathUtils.join(dir, "runtimes", runtimeFolder(sha256), "runtime");
    }
  } catch (error) { report.manifest = {error: label(error)}; return; }
  let abandoned = false;
  try {
    proc = await limit(Subprocess.call({command: PathUtils.join(gre, "bin", "skink-agent.exe"),
      arguments: ["gecko", modelPath(), native], environment, stderr: "pipe"}).then(process => {
        if (abandoned) { void process.kill().catch(() => {}); throw new Error("probe ended"); }
        return process;
      }), "spawn");
    report.spawn = {stage: "started"};
  } catch (error) { abandoned = true; report.spawn = {stage: "rejected", error: spawnError(error)}; return; }
  drain = (async () => {
    let prefix = "";
    for (let chunk; (chunk = await proc.stderr.readString());) {
      prefix = (prefix + chunk.slice(0, 512)).slice(0, 512);
      const lines = prefix.split(/\r?\n/).filter(Boolean);
      report.stderr = lines.filter(line => line === "Skink agent startup failed").join("\n");
      report.otherStderr = lines.some(line => line !== "Skink agent startup failed");
    }
  })().catch(error => { report.stderrError = label(error); });
  const ready = "skink-agent 0.2.0\n";
  try {
    const line = await limit(proc.stdout.readString(ready.length), "ready line");
    report.firstLine = line === ready || line === "skink-agent in use" ? line.trim() : "unexpected output (omitted)";
    report.ready = line === ready;
    if (report.ready) {
      await limit(proc.stdin.write(JSON.stringify({jsonrpc: "2.0", id: 1,
        method: "initialize", params: {protocolVersion: 1, clientCapabilities: {}}}) + "\n"), "send initialize");
    }
    await limit(proc.stdin.close(), "close stdin");
    if (report.ready) {
      const readReply = async () => {
        let data = "";
        for (let chunk; (chunk = await proc.stdout.readString());) {
          data += chunk;
          if (data.length > 16384) return "reply exceeded limit";
          let newline;
          while ((newline = data.indexOf("\n")) >= 0) {
            const value = JSON.parse(data.slice(0, newline));
            data = data.slice(newline + 1);
            if (value.id === 1) return value.result?.protocolVersion === 1 ? "ok" : "rejected";
          }
        }
        return "pipe closed before response";
      };
      report.initialize = await limit(readReply(), "read initialize");
    }
  } catch (error) { report.pipeError = label(error); }
  try { report.exitCode = (await limit(proc.wait(), "agent exit")).exitCode; }
  catch (error) { report.exitError = label(error); }
  try { await limit(drain, "stderr end", 1000); } catch {}
})().catch(error => { report.probeError = label(error); }).finally(async () => {
  if (proc && report.exitCode === null) {
    try { await limit(proc.kill(), "stop agent", 1800); } catch {}
  }
  done(report);
});
'@

try {
    if (-not (Test-Path -LiteralPath $App -PathType Leaf)) { throw 'Installed Skink not found' }
    $stage = 'temporary profile'
    New-Item -ItemType Directory -Path $profile -Force | Out-Null
    $prefs = @'
user_pref("marionette.port", 0);
user_pref("skink.app.enabled", false);
user_pref("browser.startup.homepage", "about:blank");
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("network.proxy.type", 1);
user_pref("network.proxy.http", "127.0.0.1");
user_pref("network.proxy.http_port", 9);
user_pref("network.proxy.ssl", "127.0.0.1");
user_pref("network.proxy.ssl_port", 9);
user_pref("toolkit.crashreporter.enabled", false);
'@
    [IO.File]::WriteAllText((Join-Path $profile 'user.js'), $prefs, $utf8)
    $stage = 'launch installed browser'
    $names = 'MOZ_HEADLESS','MOZ_REMOTE_ALLOW_SYSTEM_ACCESS','MOZ_CRASHREPORTER_DISABLE','MOZ_MARIONETTE_HOST','TEMP','TMP'
    $saved = @{}
    try {
        foreach ($key in $names) { $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
        foreach ($key in $names[0..2]) { [Environment]::SetEnvironmentVariable($key, '1', 'Process') }
        [Environment]::SetEnvironmentVariable('MOZ_MARIONETTE_HOST', $null, 'Process')
        foreach ($key in 'TEMP','TMP') { [Environment]::SetEnvironmentVariable($key, $root, 'Process') }
        $argv = '--marionette --profile "{0}" --no-remote --wait-for-browser -browser about:blank' -f $profile
        if ($CheckStdio) { $argv += ' --purgecaches' }
        $App = (Resolve-Path -LiteralPath $App).Path
        if ($CheckStdio) {
            # Use ShellExecuteEx, not a console launch with redirected handles.
            $start = [Diagnostics.ProcessStartInfo]::new($App, $argv)
            $start.UseShellExecute = $true
            $start.WorkingDirectory = Split-Path -Parent $App
            $browser = [Diagnostics.Process]::Start($start)
        } else {
            $browser = Start-Process -FilePath $App -ArgumentList $argv -WorkingDirectory (Split-Path -Parent $App) -PassThru
        }
        $null = $browser.Handle
    } finally {
        foreach ($key in $names) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
    }
    $stage = 'Marionette port'
    $activePort = Join-Path $profile 'MarionetteActivePort'
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    $port = 0
    do {
        if ($browser.HasExited) { throw ('Browser exited before Marionette: ' + $browser.ExitCode) }
        if (Test-Path -LiteralPath $activePort) {
            $text = [IO.File]::ReadAllText($activePort).Trim()
            if ([int]::TryParse($text, [ref]$port) -and $port -gt 0 -and $port -le 65535) { break }
        }
        Start-Sleep -Milliseconds 180
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($port -le 0 -or $port -gt 65535) { throw 'Marionette port did not appear' }
    $tcp = [Net.Sockets.TcpClient]::new()
    if (-not $tcp.ConnectAsync('127.0.0.1', $port).Wait(4000)) { throw 'Marionette connect timed out' }
    $wire = $tcp.GetStream()
    $wire.ReadTimeout = 48000
    $wire.WriteTimeout = 4000
    $hello = Receive-Frame
    if ($hello.marionetteProtocol -ne 3) { throw 'Unexpected Marionette greeting' }
    $stage = 'Marionette session'
    $null = Send-Command 'WebDriver:NewSession' @{'moz:windowless'=$true}
    $null = Send-Command 'Marionette:SetContext' @{value='chrome'}
    $null = Send-Command 'WebDriver:SetTimeouts' @{script=43000}
    $stage = 'chrome window'
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    $selected = $false
    do {
        $handles = Send-Command 'WebDriver:GetWindowHandles' @{}
        foreach ($handle in $handles) {
            if ($null -eq $handle) { continue }
            try {
                $null = Send-Command 'WebDriver:SwitchToWindow' @{handle=[string]$handle; focus=$false}
                $type = Send-Command 'WebDriver:ExecuteScript' @{script='return document.documentElement?.getAttribute("windowtype");'; args=@()}
                if ($type.value -eq 'navigator:browser') { $selected = $true; break }
            } catch { if ($_.Exception.Message -notmatch 'no such window') { throw } }
        }
        if (-not $selected) { Start-Sleep -Milliseconds 180 }
    } while (-not $selected -and [DateTime]::UtcNow -lt $deadline)
    if (-not $selected) { throw 'No browser chrome window appeared' }
    $stage = 'agent probe'
    if ($CheckStdio) { $javascript = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'check-windows-stdio.js')) }
    $jsArgs = @($store)
    if ($CheckStdio) { $jsArgs += $Leg }
    $answer = Send-Command 'WebDriver:ExecuteAsyncScript' @{script=$javascript; args=$jsArgs}
    $report.result = $answer.value
    $stage = 'completed'
} catch {
    $message = $_.Exception.Message
    # Do not print raw stack traces, filesystem paths or execute-script data.
    $report.transportError = if ($message -match '^(Invalid Marionette frame(?: length)?|Marionette closed the connection|Unexpected Marionette (?:response|greeting)|Installed Skink not found|Browser exited before Marionette: -?\d+|Marionette port did not appear|Marionette connect timed out|Marionette command rejected: [a-z ]+|No browser chrome window appeared)$') { $message } else { $_.Exception.GetType().Name }
} finally {
    $report.stage = $stage
    if ($wire) {
        if ($browser -and -not $browser.HasExited) {
            try { $wire.ReadTimeout = 2000; $null = Send-Command 'Marionette:Quit' @{flags=@('eAttemptQuit')} } catch {}
        }
        $wire.Dispose()
    }
    if ($tcp) { $tcp.Dispose() }
    if ($browser) {
        if (-not $browser.WaitForExit(5000)) {
            & "$env:SystemRoot\System32\taskkill.exe" /T /F /PID $browser.Id 2>$null | Out-Null
            $null = $browser.WaitForExit(3000)
        }
        $browser.Dispose()
    }
    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
        if (-not (Test-Path -LiteralPath $root)) { $report.cleaned = $true; break }
        Start-Sleep -Milliseconds 150
    }
}
ConvertTo-Json -InputObject $report -Depth 8
if ($stage -ne 'completed' -or -not $report.cleaned) { exit 1 }
if ($CheckStdio) {
    if ($report.result.failure -or $report.result.phase -notin 'ready','unavailable' -or
        -not $report.result.spawns.Count) { exit 1 }
} elseif (-not $report.result.ready -or $report.result.initialize -ne 'ok' -or $report.result.exitCode -ne 0) { exit 1 }
exit 0
