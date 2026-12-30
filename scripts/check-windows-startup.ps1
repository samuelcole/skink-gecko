# Run only on a disposable GitHub-hosted Windows runner.
param([string]$ProbeRoot, [string]$ExpectedSid)
$ErrorActionPreference = 'Stop'

if ($ProbeRoot) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($identity.User.Value -ne $ExpectedSid -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Not the fresh standard-user account'
    }
    $homeDir = [Environment]::GetFolderPath('UserProfile')
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    $roaming = [Environment]::GetFolderPath('ApplicationData')
    if (-not $homeDir -or (Split-Path -Leaf $homeDir) -ne ($identity.Name -split '\\')[-1] -or
        -not $local -or -not $roaming -or (Test-Path (Join-Path $local 'Skink'))) {
        throw 'The standard-user profile is not loaded or its Skink data is not fresh'
    }
    $python = Get-Content -LiteralPath "$ProbeRoot\python.txt" -Raw
    & $python -I "$ProbeRoot\check-windows-startup.py" $homeDir $local $roaming "$ProbeRoot\results"
    exit $LASTEXITCODE
}

if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This installs the app and creates an account. Use a GitHub-hosted Windows runner only.'
}

$repo = Split-Path -Parent $PSScriptRoot
$setup = Join-Path $repo 'dist\skink-gecko-162.0.1+31-setup.exe'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $setup).Hash -ne 'c497008c2d9749a55596c1419ceea5cea198d288dd74be6596091b128b51e9c4') {
    throw 'Unexpected installer digest'
}
$install = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "Installer exited with $($install.ExitCode)" }

$root = Join-Path $env:PUBLIC ('SkinkCheck-' + [guid]::NewGuid().ToString('N'))
$results = Join-Path $root 'results'
New-Item -ItemType Directory -Path $results -Force | Out-Null
Copy-Item "$PSScriptRoot\check-windows-startup.ps1", "$PSScriptRoot\check-windows-startup.py" -Destination $root
$python = (Get-Command python.exe).Source
Set-Content -LiteralPath "$root\python.txt" -Value $python -NoNewline
& $python -m pip install --quiet --target "$root\deps" marionette_driver==3.8.0
if ($LASTEXITCODE -ne 0) { throw 'Could not install the Marionette client' }

$name = 'SkinkProbe' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$password = ConvertTo-SecureString ('Aa2!' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
$user = New-LocalUser -Name $name -Password $password
try {
    $members = @(Get-LocalGroupMember -SID 'S-1-5-32-545')
    if ($user.SID.Value -notin $members.SID.Value) { Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user }
    & icacls.exe $root /grant ('*{0}:(OI)(CI)RX' -f $user.SID.Value) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant read access to the probe' }
    & icacls.exe $results /grant ('*{0}:(OI)(CI)M' -f $user.SID.Value) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant write access to the probe results' }
    $credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
    $argv = '-NoLogo -NoProfile -NonInteractive -File "{0}\check-windows-startup.ps1" -ProbeRoot "{0}" -ExpectedSid {1}' -f $root, $user.SID.Value
    $probe = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
        -ArgumentList $argv -Credential $credential -LoadUserProfile -WorkingDirectory $root -PassThru
    if (-not $probe.WaitForExit(240000)) {
        & taskkill.exe /T /F /PID $probe.Id | Out-Null
        throw 'Standard-user probe timed out'
    }
    if ($probe.ExitCode -ne 0) { throw "Standard-user probe exited with $($probe.ExitCode); read its JSON artifact" }
} finally {
    $output = Join-Path $repo 'startup-results'
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    foreach ($file in 'cold.json','instrumented.json') {
        $receipt = Join-Path $results $file
        if (Test-Path -LiteralPath $receipt -PathType Leaf) { Copy-Item -LiteralPath $receipt -Destination $output }
    }
    Remove-LocalUser -InputObject $user
}
