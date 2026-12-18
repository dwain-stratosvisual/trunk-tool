# Compiled into "Trunk Tool.exe" by GitHub Actions (ps2exe, -requireAdmin -noConsole).
# Starts app\app.ps1 next to the exe.
$dir = Split-Path ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName)
$app = Join-Path $dir "app\app.ps1"
if (-not (Test-Path $app)) {
 Add-Type -AssemblyName System.Windows.Forms
 [void][System.Windows.Forms.MessageBox]::Show("Trunk Tool can't find its 'app' folder.`n`nThe zip has to be extracted first: right-click the downloaded zip > Extract All..., then open the extracted 'Trunk Tool' folder and run Trunk Tool.exe from there (keep the 'app' folder next to it).", "Trunk Tool", "OK", "Warning")
 exit 1
}
# Clear the 'downloaded from the internet' mark so Windows lets the app's files run
Get-ChildItem -Path $dir -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
Start-Process powershell.exe -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File `"$app`""
