# Check the installer's update mode (src/browser/installer/windows/nsis/skink-update.nsh)
# without building Firefox: real NSIS and Mozilla's real permission code, around a
# stand-in app and installer. Run it on a throwaway Windows machine as an administrator.
# It needs makensis, and makes a standard user to check what happens without permission.

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot
$here = "$PSScriptRoot\windows-update"
$makensis = (Get-Command makensis -ErrorAction SilentlyContinue).Source
if (-not $makensis) { $makensis = "${env:ProgramFiles(x86)}\NSIS\makensis.exe" }
$failed = @()

$work = Join-Path $env:PUBLIC 'skink-update-test'
if (Test-Path $work) { throw "$work already exists" }
New-Item -ItemType Directory "$work\plugins", "$work\setup\core\bin" | Out-Null

# Mozilla's own files, from the Firefox release Skink is built from.
$commit = (Select-String -Path "$repo\firefox.txt" -Pattern '^FIREFOX_COMMIT=(\w+)').Matches[0].Groups[1].Value
$raw = "https://raw.githubusercontent.com/mozilla-firefox/firefox/$commit"
curl.exe -fsSL --retry 3 "$raw/other-licenses/nsis/Plugins/UAC.dll" -o "$work\plugins\UAC.dll"
if ($LASTEXITCODE) { throw 'No UAC.dll' }
curl.exe -fsSL --retry 3 "$raw/toolkit/mozapps/installer/windows/nsis/common.nsh" -o "$work\common.nsh"
if ($LASTEXITCODE) { throw 'No common.nsh' }
$elevate = [regex]::Match((Get-Content -Raw "$work\common.nsh"), '(?ms)^!macro ElevateUAC\r?\n.*?^!macro ElevateUACCall\r?\n.*?^!macroend')
if (-not $elevate.Success) { throw 'No ElevateUAC in common.nsh' }
Set-Content "$work\elevate.nsh" $elevate.Value

function Nsis([string[]]$Arguments) {
  & $makensis /V2 /INPUTCHARSET UTF8 @Arguments
  if ($LASTEXITCODE) { throw "makensis failed: $Arguments" }
}
Nsis "/DOUT=$work\old.exe", '/DVERSION=old', "$here\app.nsi"
Nsis "/DOUT=$work\setup\core\skink.exe", '/DVERSION=new', "$here\app.nsi"
Nsis "/DOUT=$work\setup\setup.exe", "/DWORK=$work", "/DPLUGINS=$work\plugins",
  "/DUPDATE=$repo\src\browser\installer\windows\nsis", "$here\setup.nsi"
Set-Content "$work\setup\core\bin\agent.txt" 'new agent'
Set-Content "$work\setup\core\last.txt" 'new last file'
# The updater reads the build number that packaging puts in the installer, so Windows must find it.
curl.exe -fsSL --retry 3 "$raw/other-licenses/7zstub/firefox/7zSD.Win32.sfx" -o "$work\stub.sfx"
if ($LASTEXITCODE) { throw 'No 7zSD.Win32.sfx' }
python "$PSScriptRoot\windows-installer-icon.py" "$repo\branding\firefox.ico" "$work\stub.sfx" 162.0.1+70007 --output "$work\stub.exe"
if ($LASTEXITCODE) { throw 'No branded stub' }
icacls $work /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null

$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$env:SKINK_TEST_FOLDER = $work

function Check($What, $Ok) {
  if (-not $Ok) { throw $What }
  Write-Output "     $What"
}
function Opened { if (Test-Path "$work\opened.txt") { @(Get-Content "$work\opened.txt") } else { @() } }
function WaitFor($What, [scriptblock]$Test, $Seconds = 30) {
  $end = (Get-Date).AddSeconds($Seconds)
  while (-not (& $Test)) {
    if ((Get-Date) -gt $end) { throw "Timed out waiting for $What" }
    Start-Sleep -Milliseconds 100
  }
}
function StopAll {
  Remove-Item "$work\hold" -ErrorAction SilentlyContinue
  Get-Process | Where-Object { $_.Path -like "$work\*" -or $_.Path -like "$app*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 300
}
function OldApp($Folder) {
  StopAll
  Remove-Item "$Folder*", "$work\opened.txt", "$work\installed.txt", "$work\hanging" -Recurse -Force -ErrorAction SilentlyContinue
  Remove-ItemProperty $run SkinkUpdate -ErrorAction SilentlyContinue
  New-Item -ItemType Directory "$Folder\bin", "$Folder\uninstall" | Out-Null
  Set-Content "$Folder\uninstall\shortcuts_log.ini" 'old list'
  Copy-Item "$work\old.exe" "$Folder\skink.exe"
  Set-Content "$Folder\bin\agent.txt" 'old agent'
  Set-Content "$Folder\kept.txt" 'a file the installer does not know'
  $env:SKINK_TEST_INSTALL = ''
}
function Is($Folder, $Version) {
  $exe = if ($Version -eq 'old') { "$work\old.exe" } else { "$work\setup\core\skink.exe" }
  (Test-Path "$Folder\skink.exe") -and
    (Get-FileHash "$Folder\skink.exe").Hash -eq (Get-FileHash $exe).Hash -and
    (Get-Content "$Folder\bin\agent.txt") -eq "$Version agent" -and
    (Test-Path "$Folder\last.txt") -eq ($Version -eq 'new') -and
    (Test-Path "$Folder\kept.txt")
}
function Clean($Folder) { @(Get-Item "$Folder.*" -ErrorAction SilentlyContinue).Count -eq 0 }
function Retry { (Get-ItemProperty $run -ErrorAction SilentlyContinue).PSObject.Properties['SkinkUpdate'] }
function Update($Folder, $Id = 0) {
  Start-Process "$work\setup\setup.exe" -PassThru -WorkingDirectory $Folder -ArgumentList (
    @('/S', "/SkinkUpdate=$Id", "`"/InstallDirectoryPath=$Folder`"", "`"/SkinkInstaller=$work\setup\setup.exe`""))
}
# Windows says so itself when policy refuses an administrator request. Close that message, as a person would.
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Windows {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
  public static List<string> Close(uint process) {
    var titles = new List<string>();
    EnumWindows((window, data) => {
      uint id; GetWindowThreadProcessId(window, out id);
      if (id == process && IsWindowVisible(window)) {
        var text = new StringBuilder(300); GetWindowText(window, text, 300);
        titles.Add(text.ToString()); PostMessage(window, 0x10, IntPtr.Zero, IntPtr.Zero);
      }
      return true;
    }, IntPtr.Zero);
    return titles;
  }
}
'@
function FinishRefused($Process) {
  for ($i = 0; $i -lt 60 -and -not $Process.WaitForExit(1000); $i++) {
    foreach ($title in [Windows]::Close($Process.Id)) { Write-Output "     closed a window called '$title'" }
  }
  if (-not $Process.HasExited) {
    Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'setup.exe', 'consent.exe' } |
      ForEach-Object { Write-Output "     still running: $($_.ProcessId) $($_.CommandLine)" }
    throw 'The installer did not finish'
  }
}
function Finish($Process, $Seconds = 60) {
  if (-not $Process.WaitForExit($Seconds * 1000)) { throw 'The installer did not finish' }
}
function Test($Name, [scriptblock]$Body) {
  try { & $Body; Write-Output "ok   $Name" }
  catch { $script:failed += $Name; Write-Output "FAIL ${Name}: $_" }
}

$app = "$env:ProgramFiles\Skink Update Test"

Test 'the installer names Skink and its build' {
  $version = (Get-Item "$work\stub.exe").VersionInfo
  Check 'the version and build' ($version.ProductVersion -eq '162.0.1+70007')
  Check 'the name and publisher' ($version.ProductName -eq 'Skink' -and $version.CompanyName -eq 'Skink')
}

Test 'installing by hand works' {
  OldApp $app
  Finish (Start-Process "$work\setup\setup.exe" -PassThru -ArgumentList '/S', "/InstallDirectoryPath=`"$app`"")
  Check 'the new version is complete' (Is $app 'new')
  Copy-Item "$app\uninstall\helper.exe" "$work\helper.exe"
}

Test 'an update waits for Skink, installs and reopens it' {
  OldApp $app
  Set-Content "$work\hold" ''
  $skink = Start-Process "$app\skink.exe" -PassThru
  WaitFor 'the old app' { @(Opened).Count -eq 1 }
  $setup = Update $app $skink.Id
  WaitFor 'the ready file' { Test-Path "$app.ready-$($skink.Id)" }
  Start-Sleep 2
  Check 'nothing changes while Skink is open' ((Is $app 'old') -and -not (Test-Path "$app.before-update"))
  Check 'a retry is set for the next sign-in' (Retry)
  Remove-Item "$work\hold"
  Finish $setup
  Check 'the new version is complete' (Is $app 'new')
  WaitFor 'Skink to reopen' { @(Opened).Count -eq 2 }
  Check 'the new version opened once' (@(Opened)[1] -eq 'new')
  Check 'the uninstaller still knows every shortcut' ((Get-Content "$app\uninstall\shortcuts_log.ini") -eq 'old list')
  Check 'nothing is left beside it' (Clean $app)
  Check 'the retry is gone' (-not (Retry))
}

foreach ($how in 'partial', 'error') {
  Test "a failed install ($how) puts the old version back" {
    OldApp $app
    $env:SKINK_TEST_INSTALL = $how
    Finish (Update $app)
    Check 'the install was tried' (Test-Path "$work\installed.txt")
    Check 'the old version is complete' (Is $app 'old')
    WaitFor 'Skink to reopen' { @(Opened).Count -eq 1 }
    Check 'the old version opened' (@(Opened)[0] -eq 'old')
    Check 'nothing is left beside it' (Clean $app)
    Check 'the retry is gone' (-not (Retry))
  }
}

Test 'an update killed partway finishes at the next sign-in' {
  OldApp $app
  $env:SKINK_TEST_INSTALL = 'hang'
  Update $app | Out-Null
  WaitFor 'the install to start' { Test-Path "$work\hanging" }
  StopAll
  Check 'the whole old version is set aside' (Is "$app.before-update" 'old')
  $retry = (Retry).Value
  Check 'a retry is set' $retry
  $env:SKINK_TEST_INSTALL = ''
  $parts = [regex]::Match($retry, '^"([^"]+)" (.*)$')
  # The half-updated copy is opened before the retry can replace it.
  Set-Content "$work\hold" ''
  Start-Process "$app\skink.exe"
  WaitFor 'the half-updated app' { @(Opened).Count -eq 1 }
  Finish (Start-Process $parts.Groups[1].Value -ArgumentList $parts.Groups[2].Value -PassThru) 180
  Check 'the old version is still set aside' (Is "$app.before-update" 'old')
  Start-Sleep 1
  Check 'the half-updated app is not opened again' (@(Opened).Count -eq 1)
  Check 'the retry stays for the next sign-in' (Retry)
  StopAll
  Finish (Start-Process $parts.Groups[1].Value -ArgumentList $parts.Groups[2].Value -PassThru)
  Check 'the new version is complete' (Is $app 'new')
  Check 'nothing is left beside it' (Clean $app)
  Check 'the retry is gone' (-not (Retry))
}

foreach ($beside in 'update-trash', 'before-update') {
Test "a link in place of .$beside is refused, and nothing behind it is deleted" {
  OldApp $app
  Remove-Item "$work\elsewhere" -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory "$work\elsewhere" | Out-Null
  Set-Content "$work\elsewhere\mine.txt" 'mine'
  New-Item -ItemType Junction -Path "$app.$beside" -Target "$work\elsewhere" | Out-Null
  Check 'the link is in place' (Test-Path "$app.$beside\mine.txt")
  Finish (Update $app)
  Check 'the file behind the link is still there' (Test-Path "$work\elsewhere\mine.txt")
  Check 'the old version is complete' (Is $app 'old')
  [IO.Directory]::Delete("$app.$beside") # Only the link.
}
}

foreach ($place in "$app.update-trash", "$app.before-update", $app) {
Test "a link inside $(Split-Path -Leaf $place) is removed without touching what it points to" {
  OldApp $app
  Remove-Item "$work\elsewhere" -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force "$work\elsewhere\deeper", "$place\folder" | Out-Null
  Set-Content "$work\elsewhere\mine.txt" 'mine'
  Set-Content "$work\elsewhere\deeper\mine.txt" 'mine'
  New-Item -ItemType Junction -Path "$place\folder\link" -Target "$work\elsewhere" | Out-Null
  Check 'the link is in place' (Test-Path "$place\folder\link\mine.txt")
  Finish (Update $app)
  Check 'the files behind the link are still there' ((Test-Path "$work\elsewhere\mine.txt") -and (Test-Path "$work\elsewhere\deeper\mine.txt"))
  Check 'the new version is complete' (Is $app 'new')
  Check 'nothing is left beside it' (Clean $app)
}
}

# Stop an update partway, and return what the next sign-in would run.
function Interrupt {
  OldApp $app
  $env:SKINK_TEST_INSTALL = 'hang'
  Update $app | Out-Null
  WaitFor 'the install to start' { Test-Path "$work\hanging" }
  StopAll
  $env:SKINK_TEST_INSTALL = ''
  Remove-Item "$work\installed.txt", "$work\opened.txt" -ErrorAction SilentlyContinue
  (Retry).Value
}
function SignIn($Command) {
  $parts = [regex]::Match($Command, '^"([^"]+)" (.*)$')
  Finish (Start-Process $parts.Groups[1].Value -ArgumentList $parts.Groups[2].Value -PassThru)
  Start-Sleep 1
}

Test 'installing by hand ends an interrupted update' {
  $retry = Interrupt
  Finish (Start-Process "$work\setup\setup.exe" -PassThru -ArgumentList '/S', "/InstallDirectoryPath=`"$app`"")
  Check 'the version installed by hand is complete' (Test-Path "$app\last.txt")
  Check 'nothing is left beside it' (Clean $app)
  Check 'the retry is gone' (-not (Retry))
  # Another person's retry can't be reached from here, so it has to be harmless.
  Set-Content "$app\last.txt" 'newer than the retry'
  Remove-Item "$work\installed.txt"
  SignIn $retry
  Check 'a retry that is left changes nothing' ((Get-Content "$app\last.txt") -eq 'newer than the retry' -and -not (Test-Path "$work\installed.txt"))
  Check 'and opens nothing' (@(Opened).Count -eq 0)
}

Test 'removing Skink ends an interrupted update' {
  $retry = Interrupt
  New-Item -ItemType Directory -Force "$app\uninstall" | Out-Null
  Copy-Item "$work\helper.exe" "$app\uninstall\helper.exe"
  Finish (Start-Process "$app\uninstall\helper.exe" -PassThru -ArgumentList '/S', "_?=$app\uninstall")
  Check 'Skink is gone' (-not (Test-Path "$app\skink.exe"))
  Check 'nothing is left beside it' (Clean $app)
  Check 'the retry is gone' (-not (Retry))
  SignIn $retry
  Check 'a retry that is left does not bring Skink back' (-not (Test-Path "$app\skink.exe"))
}

foreach ($asked in $true, $false) {
Test "a copy that stays open stops the update before anything changes (the one that asked: $asked)" {
  OldApp $app
  Set-Content "$work\hold" ''
  $skink = Start-Process "$app\skink.exe" -PassThru
  WaitFor 'the old app' { @(Opened).Count -eq 1 }
  Finish (Update $app $(if ($asked) { $skink.Id } else { 0 })) 180
  Check 'the old version is complete' (Is $app 'old')
  Check 'no install was tried' (-not (Test-Path "$work\installed.txt"))
  Check 'nothing is left beside it' (Clean $app)
  Start-Sleep 1
  Check 'Skink reopens only if the one that asked has closed' (@(Opened).Count -eq $(if ($asked) { 1 } else { 2 }))
  Check 'the retry is gone' (-not (Retry))
}
}

# A standard user, whose requests for an administrator Windows refuses by itself.
$policy = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
Write-Output "EnableLUA: $((Get-ItemProperty $policy).EnableLUA)"
$before = (Get-ItemProperty $policy).ConsentPromptBehaviorUser
Set-ItemProperty $policy ConsentPromptBehaviorUser 0
$password = "Sk1nk-$([guid]::NewGuid())"
$secret = ConvertTo-SecureString $password -AsPlainText -Force
New-LocalUser skinktest -Password $secret | Out-Null
Add-LocalGroupMember -SID S-1-5-32-545 -Member skinktest
$person = [pscredential]::new("$env:COMPUTERNAME\skinktest", $secret)
function UpdateAsPerson($Folder) {
  Start-Process "$work\setup\setup.exe" -PassThru -Credential $person -LoadUserProfile -WorkingDirectory $work -ArgumentList (
    '/S', '/SkinkUpdate=1', "`"/InstallDirectoryPath=$Folder`"", "`"/SkinkInstaller=$work\setup\setup.exe`"")
}
try {
  Test 'without permission nothing changes, and there is no second copy' {
    OldApp $app
    FinishRefused (UpdateAsPerson $app)
    Check 'the old version is complete' (Is $app 'old')
    Check 'no install was tried' (-not (Test-Path "$work\installed.txt"))
    Check 'nothing says Skink may close' (Clean $app)
  }
  Test 'an install in the person''s own folder needs no permission' {
    $script:app = "$work\own folder\Skink"
    OldApp $app
    icacls "$work\own folder" /grant 'skinktest:(OI)(CI)F' | Out-Null
    Finish (UpdateAsPerson $app)
    Check 'the new version is complete' (Is $app 'new')
    Check 'nothing is left beside it' (Clean $app)
  }
} finally {
  StopAll
  Set-ItemProperty $policy ConsentPromptBehaviorUser $before
  Remove-LocalUser skinktest
  Remove-Item "$env:ProgramFiles\Skink Update Test*" -Recurse -Force -ErrorAction SilentlyContinue
}

if ($failed) { Write-Output "$($failed.Count) failed"; exit 1 }
Write-Output 'All passed'
