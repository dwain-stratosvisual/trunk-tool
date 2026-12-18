# Compiled into "Trunk Tool.exe" by GitHub Actions (ps2exe, -requireAdmin -noConsole).
# Starts app\app.ps1 next to the exe.
$dir = Split-Path ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName)
Start-Process powershell.exe -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File `"$dir\app\app.ps1`""
