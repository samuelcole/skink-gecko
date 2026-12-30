# Exercise the packaged UI after a Start-menu-style launch with no std handles.
[CmdletBinding()]
param([string]$App, [string]$MemoryArchive)
if (-not $App) {
    $App = "$env:ProgramFiles\Skink\skink.exe"
    if (-not (Test-Path -LiteralPath $App -PathType Leaf)) { $App = "$env:ProgramFiles\Skink Gecko\skink.exe" }
}
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
$id = 0
$browser = $tcp = $wire = $null
$stage = 'installed app'
$local = [Environment]::GetFolderPath('LocalApplicationData')
if (-not $local) { throw 'LocalAppData is not available for this Windows user' }
$root = Join-Path $local ('skprobe-' + [guid]::NewGuid().ToString('N').Substring(0, 16))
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

try {
    if (-not (Test-Path -LiteralPath $App -PathType Leaf)) { throw 'Installed Skink not found' }
    if ($MemoryArchive) { $MemoryArchive = (Resolve-Path -LiteralPath $MemoryArchive).Path }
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
    $escaped = ConvertTo-Json -InputObject $store -Compress
    $prefs += "`nuser_pref(""skink.goose.dataRoot"", $escaped);`n"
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
        $App = (Resolve-Path -LiteralPath $App).Path
        # ShellExecuteEx leaves the GUI browser with no inherited console streams.
        $start = [Diagnostics.ProcessStartInfo]::new($App, $argv)
        $start.UseShellExecute = $true
        $start.WorkingDirectory = Split-Path -Parent $App
        $browser = [Diagnostics.Process]::Start($start)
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
    $wire.ReadTimeout = if ($MemoryArchive) { 220000 } else { 38000 }
    $wire.WriteTimeout = 4000
    $hello = Receive-Frame
    if ($hello.marionetteProtocol -ne 3) { throw 'Unexpected Marionette greeting' }
    $stage = 'Marionette session'
    $null = Send-Command 'WebDriver:NewSession' @{'moz:windowless'=$true}
    $null = Send-Command 'Marionette:SetContext' @{value='chrome'}
    $scriptTimeout = if ($MemoryArchive) { 210000 } else { 35000 }
    $null = Send-Command 'WebDriver:SetTimeouts' @{script=$scriptTimeout}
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
    $stage = 'Skink window and ACP handshake'
    $check = @'
const done = arguments[arguments.length - 1];
const [archive, store] = arguments;
const report = { handlesAbsent: null, phase: null };
(async () => {
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const kernel = ctypes.open("kernel32");
  try {
    const get = kernel.declare("GetStdHandle", ctypes.winapi_abi, ctypes.voidptr_t, ctypes.uint32_t);
    // STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE.
    report.handlesAbsent = [0xfffffff6, 0xfffffff5, 0xfffffff4].map(id => get(id).isNull());
  } finally { kernel.close(); }
  if (!report.handlesAbsent.every(Boolean)) return;
  const { openSkinkWindow } = ChromeUtils.importESModule("moz-src:///browser/components/BrowserContentHandler.sys.mjs");
  const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const start = Date.now();
  const win = openSkinkWindow();
  while (!win.closed && Date.now() - start < 30000) {
    report.phase = win.document.querySelector('[data-testid="agent-status"]')?.dataset.state ?? null;
    if (["ready", "unavailable", "closed"].includes(report.phase)) break;
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  report.elapsedMs = Date.now() - start;
  if (!archive || report.phase !== "ready") return;

  // Stand in only for the download. The installed manifest, hash check, tar
  // spawn, validation and final move are the packaged implementations.
  const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
  const { getSubprocessImplForTest } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const { agentEnvironment, runtimeFolder } = ChromeUtils.importESModule("resource:///actors/SkinkUIParent.sys.mjs");
  const { memoryInstaller } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
  const runtime = await memoryInstaller(store, agentEnvironment(store), runtimeFolder);
  const memory = report.memory = { downloaded: false, tarStderr: null, tarExit: null, installed: false };
  const originalDownload = Downloads.createDownload;
  const impl = getSubprocessImplForTest();
  const originalCall = impl.call;
  Downloads.createDownload = ({ source, target }) => {
    if (source.url !== runtime.url || PathUtils.parent(target) !== PathUtils.join(store, "runtimes")) {
      throw new Error("Unexpected archive download");
    }
    return {
      async start() { await IOUtils.copy(archive, target); memory.downloaded = true; },
      async cancel() {},
    };
  };
  impl.call = async function(options) {
    const tar = /\\tar\.exe$/i.test(options.command);
    if (tar) memory.tarStderr = options.stderr;
    const proc = await originalCall.call(this, options);
    if (tar) proc.wait().then(({ exitCode }) => { memory.tarExit = exitCode; }, () => {});
    return proc;
  };
  try {
    runtime.ensureInstalled();
    await runtime.task;
    memory.state = runtime.status().state;
    memory.installed = memory.state === "installed" && await IOUtils.exists(runtime.serverBinary());
  } finally {
    Downloads.createDownload = originalDownload;
    impl.call = originalCall;
  }
})().then(() => done(report), error => { report.error = error?.name; done(report); });
'@
    $answer = Send-Command 'WebDriver:ExecuteAsyncScript' @{script=$check; args=@($MemoryArchive, $store)}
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
            $savedPreference = $ErrorActionPreference
            try {
                $ErrorActionPreference = 'Continue' # The process can exit while taskkill is starting.
                & "$env:SystemRoot\System32\taskkill.exe" /T /F /PID $browser.Id 2>$null | Out-Null
            } finally { $ErrorActionPreference = $savedPreference }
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
if ($stage -ne 'completed' -or -not $report.cleaned -or $report.result.phase -ne 'ready') { exit 1 }
if ($MemoryArchive -and (-not $report.result.memory.downloaded -or -not $report.result.memory.installed -or
    $report.result.memory.tarStderr -ne 'pipe' -or $report.result.memory.tarExit -ne 0)) { exit 1 }
exit 0
