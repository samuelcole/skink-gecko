# Run the real installer's update mode on both kinds of install: the one in Program
# Files, which must be there already, and one in a standard user's own folder, which
# this makes and removes. Run it only on a throwaway machine, as an administrator.
$ErrorActionPreference = 'Stop'
$setup = @(Get-Item "$PSScriptRoot\..\dist\*-setup.exe")
if ($setup.Count -ne 1) { throw "Want one installer in dist, found $($setup.Count)" }
# Somewhere every user can read.
$installer = "$env:PUBLIC\skink-setup.exe"
Copy-Item $setup[0].FullName $installer

$failed = @()
function Check($what, $ok) {
  if ($ok) { Write-Output "ok   $what" }
  else { $script:failed += $what; Write-Output "FAIL $what" }
}
function Programs($Folder) { @(Get-Process skink -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$Folder\*" }) }
function Close($Folder) {
  Get-Process | Where-Object { $_.Path -like "$Folder\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep 2
}
function Files($Folder) {
  # The installer's own log and its record of the install differ each time, so only check they're there.
  Get-ChildItem $Folder -Recurse -File | ForEach-Object {
    $size = if ($_.Name -in 'install.log', 'installation_telemetry.json') { 'any size' } else { $_.Length }
    "$($_.FullName.Substring($Folder.Length)) $size"
  }
}
function Update($Folder, $Options = @{}) {
  # Stand in for an older version: one changed file, and one this version doesn't have.
  Set-Content "$Folder\application.ini" 'old'
  Set-Content "$Folder\bin\old.dll" 'old'
  Add-Content -Path "$Folder\precomplete" -NoNewline -Value "remove `"bin/old.dll`"`n"
  $p = Start-Process $installer -PassThru @Options -ArgumentList (
    '/SkinkUpdate=0', "`"/InstallDirectoryPath=$Folder`"", "`"/SkinkInstaller=$installer`"")
  if (-not $p.WaitForExit(300000)) { throw 'The update did not finish within five minutes' }
  Check 'the update replaces a changed file' ((Get-Content -Raw "$Folder\application.ini") -match 'Name=')
  Check "the update removes the old version's file" (-not (Test-Path "$Folder\bin\old.dll"))
  Check 'nothing is left beside it' (@(Get-Item "$Folder.*" -ErrorAction SilentlyContinue).Count -eq 0)
  for ($i = 0; $i -lt 60 -and -not (Programs $Folder); $i++) { Start-Sleep -Milliseconds 500 }
  Check 'Skink reopens' (Programs $Folder)
  Close $Folder
}

$app = "$env:ProgramFiles\Skink"
Write-Output "Program Files"
Close $app
$before = Files $app
$desktop = "$env:PUBLIC\Desktop\Skink.lnk"
Remove-Item $desktop # A person who deleted it doesn't want it back.
Update $app
$changed = @(Compare-Object $before (Files $app))
Check "the same files as a first install $($changed.InputObject)" ($changed.Count -eq 0)
Check 'a deleted desktop shortcut stays deleted' (-not (Test-Path $desktop))
Check 'the Start menu shortcut stays' (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Skink.lnk")
$run = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue
Check 'no retry is left' (-not ($run -and $run.PSObject.Properties['SkinkUpdate']))

Write-Output "A standard user's own folder"
$secret = ConvertTo-SecureString "Sk1nk-$([guid]::NewGuid())" -AsPlainText -Force
New-LocalUser skinkperson -Password $secret | Out-Null
Add-LocalGroupMember -SID S-1-5-32-545 -Member skinkperson
$person = @{ Credential = [pscredential]::new("$env:COMPUTERNAME\skinkperson", $secret); LoadUserProfile = $true; WorkingDirectory = $env:PUBLIC }
$mine = @{}
foreach ($name in 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP') { $mine[$name] = [Environment]::GetEnvironmentVariable($name) }
try {
  # Signing in once makes the profile folder.
  Start-Process "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/c', 'exit' -Wait @person
  $theirs = (Get-CimInstance Win32_UserProfile | Where-Object { $_.LocalPath -like '*skinkperson*' }).LocalPath
  $own = "$theirs\AppData\Local\Programs\Skink"
  # Start-Process passes on this administrator's folders, and the installer can't unpack in a Temp it can't write to.
  $env:USERPROFILE = $theirs
  $env:APPDATA = "$theirs\AppData\Roaming"
  $env:LOCALAPPDATA = "$theirs\AppData\Local"
  $env:TEMP = $env:TMP = "$theirs\AppData\Local\Temp"
  $p = Start-Process $installer -PassThru @person -ArgumentList '/S', "/InstallDirectoryPath=`"$own`"" # Mozilla's installer skips an option that is quoted whole.
  if (-not $p.WaitForExit(300000)) { throw 'The install did not finish within five minutes' }
  Check 'installed for one person' (Test-Path "$own\skink.exe")
  $before = Files $own
  Update $own $person
  $changed = @(Compare-Object $before (Files $own))
  Check "the same files as a first install $($changed.InputObject)" ($changed.Count -eq 0)
  Check 'the copy in Program Files is still there' (Test-Path "$app\skink.exe")
} finally {
  foreach ($name in $mine.Keys) { [Environment]::SetEnvironmentVariable($name, $mine[$name]) }
  if ($own) { Close $own; Remove-Item $own -Recurse -Force -ErrorAction SilentlyContinue }
  Remove-LocalUser skinkperson
  Remove-Item $installer -ErrorAction SilentlyContinue # An installer that hangs still holds it. Don't hide why.
}
if ($failed) { throw "$($failed.Count) failed" }
