# On a disposable interactive runner, verify the profile chooser without opening a browser profile.
$ErrorActionPreference = 'Stop'
$app = "$env:ProgramFiles\Skink\skink.exe"
$process = Start-Process $app -ArgumentList '-P', '-no-remote' -PassThru
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  do {
    $process.Refresh()
    if ($process.HasExited) { throw 'Skink exited before opening the profile chooser' }
    if ($process.MainWindowTitle -eq 'Skink - Choose User Profile') {
      Write-Output 'ok   the profile chooser opens'
      exit 0
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "The profile chooser did not appear (caption: $($process.MainWindowTitle))"
} finally {
  if (-not $process.HasExited) { Stop-Process -InputObject $process -Force }
}
