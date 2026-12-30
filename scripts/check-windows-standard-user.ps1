# On a throwaway Windows runner or VM, sign in as a standard user first.
# Use a clean machine, without a machine-wide or earlier per-user Skink install.
# This check needs the interactive Standard setup path; /S skips that path.
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$admins = 'S-1-5-32-544'
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
    $identity.Groups.Value -contains $admins) { throw 'Sign in as a standard user, not an administrator' }
$setup = @(Get-Item "$PSScriptRoot\..\dist\*-setup.exe")
if ($setup.Count -ne 1) { throw "Want one installer in dist, found $($setup.Count)" }
$data = Join-Path $env:LOCALAPPDATA 'Skink'
$app = Join-Path $env:LOCALAPPDATA 'Programs\Skink'
$machineApp = "$env:ProgramFiles\Skink\skink.exe"
if ((Test-Path $machineApp) -or (Test-Path $app) -or (Test-Path "$data\skink.exe")) {
  throw 'Start with no machine-wide or per-user Skink install'
}

Write-Output 'Choose Standard, leave the default location, and finish without launching Skink or supplying administrator credentials.'
$p = Start-Process $setup[0].FullName -PassThru
if (-not $p.WaitForExit(300000)) { throw 'Setup did not finish within five minutes' }
if ($p.ExitCode -ne 0) { throw "Setup exited $($p.ExitCode)" }
if (-not (Test-Path "$app\skink.exe")) { throw "Missing $app\skink.exe" }
if ((Test-Path "$data\skink.exe") -or (Test-Path $machineApp)) { throw 'Setup used the data folder or the machine-wide location' }
Write-Output "ok   per-user executable is installed in $app, not in $data"
