# Run only on a disposable GitHub-hosted Windows runner.
param([string]$ProbeRoot, [string]$ExpectedSid, [switch]$PowerShellProbe)
$ErrorActionPreference = 'Stop'

if ($ProbeRoot) {
    $checks = [ordered]@{ stage = 'standard user identity'; nonAdmin = $false; freshProfile = $false
                          moduleReadable = $null; importExit = $null; probeExit = $null }
    $code = 1
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = [Security.Principal.WindowsPrincipal]::new($identity)
        if ($identity.User.Value -ne $ExpectedSid -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            throw 'Not the fresh standard-user account'
        }
        $checks.nonAdmin = $true
        $checks.stage = 'standard user profile'
        $homeDir = [Environment]::GetFolderPath('UserProfile')
        $local = [Environment]::GetFolderPath('LocalApplicationData')
        $roaming = [Environment]::GetFolderPath('ApplicationData')
        if (-not $homeDir -or (Split-Path -Leaf $homeDir) -ne ($identity.Name -split '\\')[-1] -or
            -not $local -or -not $roaming -or (Test-Path (Join-Path $local 'Skink'))) {
            throw 'The standard-user profile is not loaded or its Skink data is not fresh'
        }
        $checks.freshProfile = $true
        if ($PowerShellProbe) {
            $checks.stage = 'run fresh ShellExecute processes'
            $checks.legs = [ordered]@{}
            foreach ($leg in 'A','B','C','D') {
                $flavor = if ($leg -eq 'B') { 'patched' } else { 'baseline' }
                & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive `
                    -File "$ProbeRoot\probe-windows-agent.ps1" -App "$ProbeRoot\$flavor\skink.exe" -Leg $leg |
                    Set-Content -LiteralPath "$ProbeRoot\results\$leg.json" -Encoding UTF8
                $checks.legs[$leg] = $LASTEXITCODE
            }
            $a = Get-Content -Raw -LiteralPath "$ProbeRoot\results\A.json" | ConvertFrom-Json
            $b = Get-Content -Raw -LiteralPath "$ProbeRoot\results\B.json" | ConvertFrom-Json
            $checks.expectedComparison = $checks.legs.A -eq 0 -and $a.result.phase -eq 'unavailable' -and
                $checks.legs.B -eq 0 -and $b.result.phase -eq 'ready' -and $b.result.overlayModuleLoaded -and
                $b.result.spawns[0].stderr -eq 'pipe'
            $code = if ($checks.expectedComparison) { 0 } else { 1 }
            $checks.probeExit = $code
        } else {
        $checks.stage = 'import Marionette as standard user'
        $python = Get-Content -LiteralPath "$ProbeRoot\python.txt" -Raw
        $checks.moduleReadable = Test-Path -LiteralPath "$ProbeRoot\deps\marionette_driver\marionette.py" -PathType Leaf
        & $python -I -c 'import sys; sys.path.insert(0, sys.argv[1]); from marionette_driver.marionette import Marionette' "$ProbeRoot\deps"
        $checks.importExit = $LASTEXITCODE
        if ($checks.importExit -ne 0) { throw 'The standard user could not import the Marionette client' }
        Write-Output 'Standard-user Marionette import passed'
        $checks.stage = 'run browser probes'
        & $python -I "$ProbeRoot\check-windows-startup.py" $homeDir $local $roaming "$ProbeRoot\results"
        $code = $LASTEXITCODE
        $checks.probeExit = $code
        }
        $checks.stage = 'browser probes returned'
    } finally {
        $checks | ConvertTo-Json | Set-Content -LiteralPath "$ProbeRoot\results\standard-user.json" -Encoding UTF8
    }
    exit $code
}

if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This installs the app and creates an account. Use a GitHub-hosted Windows runner only.'
}

$repo = Split-Path -Parent $PSScriptRoot
$output = Join-Path $repo 'startup-results'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$harness = [ordered]@{ stage = 'verify installer'; userExit = $null }
$results = $user = $null
try {
    $setup = Join-Path $repo 'dist\skink-gecko-162.0.1+31-setup.exe'
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $setup).Hash -ne 'c497008c2d9749a55596c1419ceea5cea198d288dd74be6596091b128b51e9c4') {
        throw 'Unexpected installer digest'
    }
    $harness.stage = 'install verified preview'
    $install = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw "Installer exited with $($install.ExitCode)" }

    $harness.stage = 'stage probe files'
    $root = Join-Path $env:PUBLIC ('SkinkCheck-' + [guid]::NewGuid().ToString('N'))
    $results = Join-Path $root 'results'
    New-Item -ItemType Directory -Path $results -Force | Out-Null
    Copy-Item "$PSScriptRoot\check-windows-startup.ps1" -Destination $root
    if ($PowerShellProbe) {
        Copy-Item "$PSScriptRoot\probe-windows-agent.ps1", "$PSScriptRoot\check-windows-stdio.js" -Destination $root
        $harness.stage = 'create baseline and patched copies of the installed package'
        $installedApp = Join-Path $env:ProgramFiles 'Skink Gecko'
        Copy-Item -LiteralPath $installedApp -Destination "$root\baseline" -Recurse
        Copy-Item -LiteralPath $installedApp -Destination "$root\patched" -Recurse
        & python.exe "$PSScriptRoot\patch-windows-preview.py" "$root\patched"
        if ($LASTEXITCODE -ne 0) { throw 'Could not verify the startup module overlay' }
        $harness.overlayVerified = $true
    } else {
        Copy-Item "$PSScriptRoot\check-windows-startup.py" -Destination $root
        $python = (Get-Command python.exe).Source
        Set-Content -LiteralPath "$root\python.txt" -Value $python -NoNewline
        & $python -m pip install --quiet --target "$root\deps" marionette_driver==3.8.0
        if ($LASTEXITCODE -ne 0) { throw 'Could not install the Marionette client' }
    }

    $harness.stage = 'create standard user and grant read access'
    $name = 'SkinkProbe' + [guid]::NewGuid().ToString('N').Substring(0, 8)
    $password = ConvertTo-SecureString ('Aa2!' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
    $user = New-LocalUser -Name $name -Password $password
    $members = @(Get-LocalGroupMember -SID 'S-1-5-32-545')
    if ($user.SID.Value -notin $members.SID.Value) { Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user }
    # pip stages files in a separate temp folder; a same-volume move can
    # retain their old ACLs. Grant on every object, not just its parent.
    & icacls.exe $root /grant ('*{0}:(OI)(CI)RX' -f $user.SID.Value) /T | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant read access to the probe' }
    & icacls.exe $results /grant ('*{0}:(OI)(CI)M' -f $user.SID.Value) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant write access to the probe results' }
    $credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
    $argv = '-NoLogo -NoProfile -NonInteractive -File "{0}\check-windows-startup.ps1" -ProbeRoot "{0}" -ExpectedSid {1}' -f $root, $user.SID.Value
    if ($PowerShellProbe) { $argv += ' -PowerShellProbe' }
    $harness.stage = 'start standard-user process'
    $probe = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
        -ArgumentList $argv -Credential $credential -LoadUserProfile -WorkingDirectory $root -PassThru
    $null = $probe.Handle  # Keep the process handle so ExitCode is available.
    $harness.stage = 'wait for standard-user process'
    if (-not $probe.WaitForExit(420000)) {
        & taskkill.exe /T /F /PID $probe.Id | Out-Null
        throw 'Standard-user probe timed out'
    }
    $harness.userExit = $probe.ExitCode
    $harness.stage = 'standard-user process returned'
    if ($probe.ExitCode -ne 0) { throw "Standard-user probe exited with $($probe.ExitCode); read its JSON artifact" }
} finally {
    $harness | ConvertTo-Json | Set-Content -LiteralPath "$output\harness.json" -Encoding UTF8
    if ($results) {
        foreach ($file in 'standard-user.json','cold.json','instrumented.json','A.json','B.json','C.json','D.json') {
            $receipt = Join-Path $results $file
            if (Test-Path -LiteralPath $receipt -PathType Leaf) { Copy-Item -LiteralPath $receipt -Destination $output }
        }
    }
    if ($user) { Remove-LocalUser -InputObject $user }
}
