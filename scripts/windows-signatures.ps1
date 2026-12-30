# Select and verify Authenticode signatures on the Windows release runner.
param(
  [Parameter(Mandatory)]
  [ValidateSet('select-app', 'verify-app', 'select-setup', 'verify-setup', 'select-installer', 'verify-installer', 'verify-installed')]
  [string]$Step
)
$ErrorActionPreference = 'Stop'

function AppFiles($Root) {
  # Fail if the main program, agent, or uninstaller is absent, even if other PEs exist.
  foreach ($name in 'skink.exe', 'bin/skink-agent.exe', 'uninstall/helper.exe') {
    if (-not (Test-Path -LiteralPath (Join-Path $Root $name) -PathType Leaf)) { throw "Missing app file: $name" }
  }
  Get-ChildItem -LiteralPath $Root -Recurse -Force -File |
    Where-Object { $_.Extension -in '.exe', '.dll' } | Sort-Object FullName
}

function OwnPrograms($Root) {
  foreach ($name in 'skink.exe', 'bin/skink-agent.exe', 'uninstall/helper.exe') {
    Get-Item -LiteralPath (Join-Path $Root $name)
  }
}

function SelectUnsigned($Files) {
  $paths = @(foreach ($file in $Files) {
    $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
    switch ($signature.Status) {
      'NotSigned' { $file.FullName }
      'Valid' { } # Preserve the signature; SignTool checks it again before packaging.
      default { throw "Invalid existing signature ($($signature.Status)): $($file.Name)" }
    }
  })
  if (-not $paths) { throw 'No unsigned files to sign.' }
  if ($paths -match '[,\r\n]') { throw 'A signing path contains a separator used by the signing action.' }
  "files=$($paths -join ',')" >> $env:GITHUB_OUTPUT
}

function Verify($Files, $NewSignatures = @()) {
  $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin'
  $tool = Get-ChildItem -Path "$kits/*/x64/signtool.exe" -File |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
  if (-not $tool) { throw 'Windows SDK SignTool was not found.' }

  foreach ($file in $Files) {
    # /tw warns on a missing timestamp. SignTool exits 2 on warnings, 1 on errors.
    & $tool.FullName verify /pa /all /tw $file.FullName
    if ($LASTEXITCODE -ne 0) { throw "SignTool verification failed ($LASTEXITCODE): $($file.Name)" }
    if ($file.FullName -in $NewSignatures) {
      $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
      if (-not $signature.SignerCertificate) { throw "Missing signer certificate: $($file.Name)" }
      $name = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
      $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($name)))
      # No cleartext name needed in configuration. Azure's signing tool can still log the certificate subject.
      if ($digest -ne $env:SIGNING_PUBLISHER_SHA256) { throw "Unexpected signing publisher: $($file.Name)" }
    }
  }
}

switch ($Step) {
  'select-app' { SelectUnsigned (AppFiles 'dist/skink') }
  'verify-app' {
    $files = @(AppFiles 'dist/skink')
    $new = $env:SIGNED_APP_FILES -split ','
    foreach ($path in $new) {
      if ($path -notin $files.FullName) { throw 'A selected app file is missing.' }
    }
    # Skink's own programs must carry the expected publisher even if already signed.
    $own = OwnPrograms 'dist/skink'
    Verify $files ($new + $own.FullName)
  }
  { $_ -in 'select-setup', 'verify-setup', 'select-installer', 'verify-installer' } {
    if ($Step -like '*-setup') {
      $file = Get-Item -LiteralPath 'dist/installer/setup.exe'
    } else {
      $found = @(Get-ChildItem -LiteralPath 'dist' -Filter 'skink-gecko-*-setup.exe' -File)
      if ($found.Count -ne 1) { throw 'Expected exactly one finished installer.' }
      $file = $found[0]
    }
    if ($Step -like 'select-*') { SelectUnsigned $file }
    else { Verify $file $file.FullName }
  }
  'verify-installed' {
    $root = Join-Path $env:ProgramFiles 'Skink Gecko'
    Verify (AppFiles $root) (OwnPrograms $root).FullName
  }
}
