# Install, update or remove the installer in dist, and check what each leaves behind.
# It installs for the whole machine: run it only on a throwaway one, such as a CI runner.
#   scripts/check-windows-install.ps1 install | update-remove
param([Parameter(Mandatory)][ValidateSet('install', 'update-remove')][string]$Step)
$ErrorActionPreference = 'Stop'
$app = "$env:ProgramFiles\Skink"
$setup = @(Get-Item "$PSScriptRoot\..\dist\*-setup.exe")
if ($setup.Count -ne 1) { throw "Want one installer in dist, found $($setup.Count)" }
if ($setup[0].Name -notmatch '^skink-\d+(\.\d+)*\+\d+-setup\.exe$') {
  throw "Unexpected installer filename: $($setup[0].Name)"
}

function Check($what, $ok) {
  if (-not $ok) { throw "FAIL $what" }
  Write-Output "ok   $what"
}
function Uninstallers {
  @(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' |
    Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like 'Skink *' })
}
# Browsers offered under Default apps whose program is this one.
function Browsers {
  $registered = Get-ItemProperty 'HKLM:\SOFTWARE\RegisteredApplications'
  @($registered.PSObject.Properties | Where-Object { $_.Name -like 'Firefox-*' } |
    ForEach-Object { "HKLM:\$($_.Value)" } |
    Where-Object { (Get-ItemProperty $_ -ErrorAction SilentlyContinue).ApplicationName -in 'Skink', 'Skink Gecko' })
}
# Every other program's entries, such as Mozilla Firefox's, which shares some registry folders with this one.
function Others {
  $registered = Get-ItemProperty 'HKLM:\SOFTWARE\RegisteredApplications'
  $mine = @(Browsers | ForEach-Object { $_ -replace '^HKLM:\\', '' })
  $apps = $registered.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' -and $_.Value -notin $mine } |
    ForEach-Object { "$($_.Name)=$($_.Value)" }
  $installed = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' |
    Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like '*Firefox*' } |
    ForEach-Object { "$($_.DisplayName) $(Test-Path $_.DisplayIcon.Split(',')[0])" }
  (@($apps) + @($installed) | Sort-Object) -join "`n"
}
function Install {
  $p = Start-Process $setup[0].FullName -ArgumentList '/S' -Wait -PassThru
  Check 'the installer succeeds' ($p.ExitCode -eq 0)
  Check 'the app is installed' (Test-Path "$app\skink.exe")
  Check 'there is no old program folder with a second copy' (-not (Test-Path "$env:ProgramFiles\Skink Gecko\skink.exe"))
  $version = (Get-Item "$app\skink.exe").VersionInfo
  Check 'the app executable is named Skink' ($version.FileDescription -eq 'Skink' -and $version.ProductName -eq 'Skink')
  Check 'the uninstaller is named Skink' ((Get-Item "$app\uninstall\helper.exe").VersionInfo.FileDescription -eq 'Skink Helper')
  # Firefox uses these file versions to decide whether its children prefer System32.
  foreach ($dll in "$env:SystemRoot\System32\msvcp140.dll", "$app\msvcp140.dll") {
    $file = Get-Item -LiteralPath $dll -ErrorAction SilentlyContinue
    if ($file) { Write-Output "$dll version: $($file.VersionInfo.FileVersion)" }
    else { Write-Output "$dll version: absent" }
  }
  Check 'the agent runs' ((& "$app\bin\skink-agent.exe" --version) -eq 'skink-agent 0.2.0')
  $entries = @(Uninstallers)
  Check 'Installed apps lists Skink once' ($entries.Count -eq 1 -and $entries[0].DisplayName -match '^Skink \(')
  Check 'the publisher is Skink' ($entries[0].Publisher -eq 'Skink')
  $browsers = @(Browsers)
  Check 'Default apps lists Skink once' ($browsers.Count -eq 1 -and (Get-ItemProperty $browsers[0]).ApplicationName -eq 'Skink')
  $urls = Get-ItemProperty "$($browsers[0])\URLAssociations"
  $files = Get-ItemProperty "$($browsers[0])\FileAssociations"
  Check 'it opens http, https and .html' ($urls.http -and $urls.https -and $files.'.html')
  $shell = New-Object -ComObject WScript.Shell
  foreach ($folder in @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:PUBLIC\Desktop")) {
    $shortcut = Join-Path $folder 'Skink.lnk'
    Check "Skink shortcut in $folder" ((Test-Path $shortcut) -and $shell.CreateShortcut($shortcut).TargetPath -eq "$app\skink.exe")
    Check "no preview shortcut in $folder" (-not (Test-Path (Join-Path $folder 'Skink Gecko.lnk')))
  }
  # A PC with Mozilla's Firefox has its tasks too, so look for ones that name or run this one.
  $tasks = @(Get-ScheduledTask | Where-Object {
    $_.TaskName -like '*Skink*' -or ($_.Actions.Execute -join ' ') -like '*\Skink\*' })
  Check "no scheduled task $($tasks.TaskName)" ($tasks.Count -eq 0)
  Check 'no Firefox launcher' (-not (Test-Path "$app\desktop-launcher"))
}

$others = Others
Check 'Mozilla Firefox is here to compare' ($others -match '(?m)^Mozilla Firefox.* True$')
if ($Step -eq 'install') {
  Install
  Check 'other programs are untouched' ((Others) -eq $others)
  exit
}

# Data the app keeps must survive an update and a removal.
$data = "$env:LOCALAPPDATA\Skink\native", "$env:LOCALAPPDATA\Skink\models", "$env:APPDATA\Skink Gecko"
foreach ($folder in $data) {
  New-Item -ItemType Directory -Force $folder | Out-Null
  Set-Content "$folder\keep.txt" 'keep'
}
# Stand in for an update that was cut short. Installing or removing Skink by hand ends it.
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function CutShort {
  New-Item -ItemType Directory -Force "$app.before-update\bin", "$app.update-trash" | Out-Null
  Set-Content "$app.before-update\skink.exe" 'old'
  Set-Content "$app.before-update\bin\old.dll" 'old'
  if (-not (Test-Path $run)) { New-Item $run | Out-Null }
  Set-ItemProperty $run SkinkUpdate 'a retry'
}
function CheckEnded($How) {
  Check "$How clears what a cut-short update set aside" (-not (Test-Path "$app.before-update") -and -not (Test-Path "$app.update-trash"))
  Check "$How cancels its retry" ($null -eq (Get-Item $run).GetValue('SkinkUpdate'))
}
# Stand in for an older version that had a file this one doesn't.
Set-Content "$app\bin\old.dll" 'old'
Add-Content -Path "$app\precomplete" -NoNewline -Value "remove `"bin/old.dll`"`n"
CutShort
Install
CheckEnded 'installing by hand'
Check "the update removes the old version's file" (-not (Test-Path "$app\bin\old.dll"))
Check "the update replaces the old version's list" (-not (Select-String -Quiet 'old.dll' "$app\precomplete"))
CutShort
# The uninstaller copies itself elsewhere and returns at once unless told where it runs from.
$p = Start-Process "$app\uninstall\helper.exe" -ArgumentList '/S', "_?=$app\uninstall" -Wait -PassThru
Check 'the uninstaller succeeds' ($p.ExitCode -eq 0)
Check 'the app is gone' (-not (Test-Path "$app\skink.exe"))
CheckEnded 'removing Skink'
# The uninstaller can't delete its own folder while it runs from there.
$left = @(Get-ChildItem $app -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike "$app\uninstall\*" })
Check "no files are left $($left.FullName)" ($left.Count -eq 0)
Check 'Installed apps no longer lists it' (@(Uninstallers).Count -eq 0)
Check 'Default apps no longer lists it' (@(Browsers).Count -eq 0)
foreach ($folder in $data) { Check "kept $folder" (Test-Path "$folder\keep.txt") }
Check 'other programs are untouched' ((Others) -eq $others)
