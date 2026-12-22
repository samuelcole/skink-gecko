# Install, update or remove the installer in dist, and check what each leaves behind.
# It installs for the whole machine: run it only on a throwaway one, such as a CI runner.
#   scripts/check-windows-install.ps1 install | update-remove
param([Parameter(Mandatory)][ValidateSet('install', 'update-remove')][string]$Step)
$ErrorActionPreference = 'Stop'
$app = "$env:ProgramFiles\Skink Gecko"
$setup = @(Get-Item "$PSScriptRoot\..\dist\*-setup.exe")
if ($setup.Count -ne 1) { throw "Want one installer in dist, found $($setup.Count)" }

function Check($what, $ok) {
  if (-not $ok) { throw "FAIL $what" }
  Write-Output "ok   $what"
}
function Uninstallers {
  @(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' |
    Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like 'Skink Gecko*' })
}
# Browsers offered under Default apps whose program is this one.
function Browsers {
  $registered = Get-ItemProperty 'HKLM:\SOFTWARE\RegisteredApplications'
  @($registered.PSObject.Properties | Where-Object { $_.Name -like 'Firefox-*' } |
    ForEach-Object { "HKLM:\$($_.Value)" } |
    Where-Object { (Get-ItemProperty $_ -ErrorAction SilentlyContinue).ApplicationName -eq 'Skink Gecko' })
}
function Install {
  $p = Start-Process $setup[0].FullName -ArgumentList '/S' -Wait -PassThru
  Check 'the installer succeeds' ($p.ExitCode -eq 0)
  Check 'the app is installed' (Test-Path "$app\skink.exe")
  Check 'the agent runs' ((& "$app\bin\skink-agent.exe" --version) -eq 'skink-agent 0.2.0')
  $entries = @(Uninstallers)
  Check 'Installed apps lists it once' ($entries.Count -eq 1)
  Check 'the publisher is Skink' ($entries[0].Publisher -eq 'Skink')
  $browsers = @(Browsers)
  Check 'Default apps lists it once' ($browsers.Count -eq 1)
  $urls = Get-ItemProperty "$($browsers[0])\URLAssociations"
  $files = Get-ItemProperty "$($browsers[0])\FileAssociations"
  Check 'it opens http, https and .html' ($urls.http -and $urls.https -and $files.'.html')
  Check 'the Start menu has it' (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Skink Gecko.lnk")
  # A PC with Mozilla's Firefox has its tasks too, so look for ones that name or run this one.
  $tasks = @(Get-ScheduledTask | Where-Object {
    $_.TaskName -like '*Skink*' -or ($_.Actions.Execute -join ' ') -like '*Skink Gecko*' })
  Check "no scheduled task $($tasks.TaskName)" ($tasks.Count -eq 0)
  Check 'no Firefox launcher' (-not (Test-Path "$app\desktop-launcher"))
}

if ($Step -eq 'install') { Install; exit }

# Data the app keeps must survive an update and a removal.
$data = "$env:LOCALAPPDATA\Skink\native", "$env:APPDATA\Skink Gecko"
foreach ($folder in $data) {
  New-Item -ItemType Directory -Force $folder | Out-Null
  Set-Content "$folder\keep.txt" 'keep'
}
Install
# The uninstaller copies itself elsewhere and returns at once unless told where it runs from.
$p = Start-Process "$app\uninstall\helper.exe" -ArgumentList '/S', "_?=$app\uninstall" -Wait -PassThru
Check 'the uninstaller succeeds' ($p.ExitCode -eq 0)
Check 'the app is gone' (-not (Test-Path "$app\skink.exe"))
# The uninstaller can't delete its own folder while it runs from there.
$left = @(Get-ChildItem $app -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike "$app\uninstall\*" })
Check "no files are left $($left.FullName)" ($left.Count -eq 0)
Check 'Installed apps no longer lists it' (@(Uninstallers).Count -eq 0)
Check 'Default apps no longer lists it' (@(Browsers).Count -eq 0)
foreach ($folder in $data) { Check "kept $folder" (Test-Path "$folder\keep.txt") }
