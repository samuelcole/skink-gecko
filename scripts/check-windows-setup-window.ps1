# Capture the real Setup welcome window on a disposable Windows runner. Do not install from it.
param([Parameter(Mandatory)][string]$Output)
$ErrorActionPreference = 'Stop'
$setup = @(Get-Item "$PSScriptRoot\..\dist\*-setup.exe")
if ($setup.Count -ne 1) { throw "Want one installer in dist, found $($setup.Count)" }

Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class SetupWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
}
'@

# The self-extractor runs setup.exe from TEMP. Use our own directory to identify only its processes.
$scratch = Join-Path $env:TEMP ([guid]::NewGuid())
$null = New-Item -ItemType Directory $scratch
function SetupProcesses {
    Get-Process -Name setup -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$scratch\*" }
}
try {
    $launcher = Start-Process $setup[0].FullName -Environment @{ TEMP = $scratch; TMP = $scratch } -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        $window = SetupProcesses | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
        if ($window) { break }
        if ($launcher.HasExited) { throw 'The installer exited without opening its window' }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $window) { throw 'The installer window did not appear' }
    if ($window.MainWindowTitle -ne 'Skink Setup') { throw "Unexpected installer caption: $($window.MainWindowTitle)" }
    if ((Get-Item $window.Path).VersionInfo.FileDescription -ne 'Skink Installer') {
        throw 'The installer executable description is not Skink Installer'
    }

    $rect = [SetupWindow+Rect]::new()
    if (-not [SetupWindow]::GetWindowRect($window.MainWindowHandle, [ref]$rect)) { throw 'Cannot size the installer window' }
    $image = [System.Drawing.Bitmap]::new(($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($image)
        try {
            $dc = $graphics.GetHdc()
            try {
                if (-not [SetupWindow]::PrintWindow($window.MainWindowHandle, $dc, 2)) { throw 'Cannot capture the installer window' }
            } finally { $graphics.ReleaseHdc($dc) }
        } finally { $graphics.Dispose() }
        $image.Save([IO.Path]::GetFullPath($Output), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $image.Dispose() }
    Write-Output "ok   Skink Setup welcome window ($Output)"
} finally {
    SetupProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
    if ($launcher -and -not $launcher.WaitForExit(5000)) { Stop-Process -InputObject $launcher -Force }
    Remove-Item -LiteralPath $scratch -Recurse -Force
}
