# On a disposable interactive runner, verify the profile chooser without opening a browser profile.
$ErrorActionPreference = 'Stop'
$app = "$env:ProgramFiles\Skink\skink.exe"
# The launcher waits for its browser child, which owns the chooser window.
$launcher = Start-Process $app -ArgumentList '-P', '-no-remote', '--wait-for-browser' -PassThru
function BrowserChildren {
  Get-CimInstance Win32_Process -Filter "ParentProcessId = $($launcher.Id) AND Name = 'skink.exe'" |
    Where-Object { $_.ExecutablePath -eq $app } |
    ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
}
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  do {
    $launcher.Refresh()
    $window = @($launcher; BrowserChildren) | Where-Object {
      -not $_.HasExited -and $_.MainWindowTitle -eq 'Skink - Choose User Profile'
    }
    if ($window) {
      Write-Output 'ok   the profile chooser opens'
      exit 0
    }
    if ($launcher.HasExited) { throw 'Skink exited before opening the profile chooser' }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  throw 'The profile chooser did not appear'
} finally {
  BrowserChildren | Stop-Process -Force -ErrorAction SilentlyContinue
  if (-not $launcher.WaitForExit(5000)) { Stop-Process -InputObject $launcher -Force }
}
