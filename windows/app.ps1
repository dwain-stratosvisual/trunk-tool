<#
 =====================================================================================
  TRUNK TOOL - Windows app window
  Shows ui.html in WebView2 (built into Windows 10/11) and runs engine.ps1 for each
  action in the background, so the window never freezes.
  Started by "Trunk Tool.exe" (release) or TrunkTool.bat (from the repo).
 =====================================================================================
#>
$ErrorActionPreference = "Stop"
$Here    = $PSScriptRoot
$DataDir = "C:\ProgramData\TrunkTool"
$AppLog  = "$DataDir\app.log"
$Smoke   = $env:TRUNKTOOL_SMOKE   # release test: write the result here and close
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
if (-not $Smoke -and (Test-Path "$DataDir\smoke.request")) { $Smoke = (Get-Content "$DataDir\smoke.request" -Raw).Trim(); Remove-Item "$DataDir\smoke.request" -Force }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Write-AppLog($m) { try { Add-Content -Path $AppLog -Value "$(Get-Date -Format s)  $m" } catch { } }
function Show-Error($text) {
 Write-AppLog "ERROR $text"
 if ($Smoke) { Set-Content $Smoke "FAIL $text"; return }
 [void][System.Windows.Forms.MessageBox]::Show($text, "Trunk Tool", "OK", "Error")
}
# Any error while starting is shown instead of the window silently not opening
trap { Show-Error "Trunk Tool could not start:`n`n$($_.Exception.Message)`n`n(at line $($_.InvocationInfo.ScriptLineNumber))`n`nLog: $AppLog"; exit 1 }
Write-AppLog "Starting from $Here (PowerShell $($PSVersionTable.PSVersion), admin check next)"
[System.Windows.Forms.Application]::SetUnhandledExceptionMode([System.Windows.Forms.UnhandledExceptionMode]::CatchException)
[System.Windows.Forms.Application]::add_ThreadException({ param($s, $e) Show-Error "Trunk Tool hit an error:`n`n$($e.Exception.Message)" })

# Files from a downloaded zip are marked 'from the internet' and .NET won't load the DLLs - clear the mark
Get-ChildItem -Path (Split-Path $Here) -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue

# Must run as Administrator (network changes)
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList "-NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File `"$PSCommandPath`""; exit }

# ---------- WebView2 control (DLLs ship with the release; downloaded once when run from the repo) ----------
function Get-WebView2Dir {
 $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "win-arm64" } else { "win-x64" }
 foreach ($d in @("$Here\webview2", "$DataDir\webview2")) {
  if ((Test-Path "$d\Microsoft.Web.WebView2.WinForms.dll") -and (Test-Path "$d\Microsoft.Web.WebView2.Core.dll") -and (Test-Path "$d\WebView2Loader.dll")) { return $d }
 }
 $d = "$DataDir\webview2"; New-Item -ItemType Directory -Path $d -Force | Out-Null
 $zip = "$env:TEMP\webview2_sdk.zip"; $ex = "$env:TEMP\webview2_sdk"
 [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
 Invoke-WebRequest "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.2903.40" -OutFile $zip -UseBasicParsing
 if (Test-Path $ex) { Remove-Item $ex -Recurse -Force }
 Expand-Archive $zip $ex -Force
 $lib = @("$ex\lib\net462", "$ex\lib\net45") | Where-Object { Test-Path "$_\Microsoft.Web.WebView2.WinForms.dll" } | Select-Object -First 1
 Copy-Item "$lib\Microsoft.Web.WebView2.Core.dll", "$lib\Microsoft.Web.WebView2.WinForms.dll" $d -Force
 Copy-Item "$ex\runtimes\$arch\native\WebView2Loader.dll" $d -Force
 Remove-Item $zip, $ex -Recurse -Force -ErrorAction SilentlyContinue
 $d
}
try { $wvDir = Get-WebView2Dir } catch { Show-Error "Trunk Tool needs the WebView2 files and could not download them.`n`n$($_.Exception.Message)`n`nUse the release download from GitHub (it includes them), or connect to the internet once."; exit }
Write-AppLog "WebView2 files: $wvDir"
$env:PATH = "$wvDir;$env:PATH"
Add-Type -Path "$wvDir\Microsoft.Web.WebView2.Core.dll"
Add-Type -Path "$wvDir\Microsoft.Web.WebView2.WinForms.dll"
try { [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::SetLoaderDllFolderPath($wvDir) } catch { }
try { Write-AppLog ("WebView2 runtime: " + [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::GetAvailableBrowserVersionString()) }
catch { if ([System.Windows.Forms.MessageBox]::Show("Trunk Tool needs the Microsoft Edge WebView2 Runtime (free, from Microsoft).`n`nOpen the download page?", "Trunk Tool", "YesNo", "Warning") -eq "Yes") { Start-Process "https://go.microsoft.com/fwlink/p/?LinkId=2124703" }; exit }

# ---------- window ----------
$form = New-Object System.Windows.Forms.Form
$form.Text = "Trunk Tool"; $form.ClientSize = New-Object System.Drawing.Size(1020, 720); $form.MinimumSize = New-Object System.Drawing.Size(880, 620)
$form.StartPosition = "CenterScreen"
$ico = @("$Here\icon.ico", "$Here\..\icon\icon.ico") | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($ico) { $form.Icon = New-Object System.Drawing.Icon($ico) }
$wv = New-Object Microsoft.Web.WebView2.WinForms.WebView2
$wv.CreationProperties = New-Object Microsoft.Web.WebView2.WinForms.CoreWebView2CreationProperties
$wv.CreationProperties.UserDataFolder = "$env:LOCALAPPDATA\TrunkTool\WebView2"
$wv.Dock = "Fill"
$wv.DefaultBackgroundColor = [System.Drawing.Color]::FromArgb(245, 245, 247)
$form.Controls.Add($wv)

function Reply($id, $json) { $wv.CoreWebView2.PostWebMessageAsString('{"id":' + $id + ',"res":' + $json + '}') }

# ---------- run engine.ps1 in the background ----------
$script:jobs = New-Object System.Collections.ArrayList
function Start-Engine($id, $action, $payload) {
 $pf = "none"
 if ($null -ne $payload) { $pf = "$env:TEMP\trunktool_$([guid]::NewGuid().ToString('N')).json"; $payload | ConvertTo-Json -Depth 10 | Set-Content $pf -Encoding UTF8 }
 $out = "$env:TEMP\trunktool_out_$id.txt"
 $p = Start-Process powershell.exe -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$Here\engine.ps1`" -Action $action -PayloadFile `"$pf`""
 [void]$script:jobs.Add([pscustomobject]@{ Id = $id; Proc = $p; Out = $out })
}
$timer = New-Object System.Windows.Forms.Timer; $timer.Interval = 150
$timer.Add_Tick({
 foreach ($j in @($script:jobs)) {
  if (-not $j.Proc.HasExited) { continue }
  $script:jobs.Remove($j)
  $text = Get-Content $j.Out -Raw -Encoding UTF8 -ErrorAction SilentlyContinue; Remove-Item $j.Out -Force -ErrorAction SilentlyContinue
  $line = ("$text" -split "`r?`n") | Where-Object { $_ -like "@@RESULT *" } | Select-Object -Last 1
  if ($line) { Reply $j.Id $line.Substring(9); if ($script:firstReply -ne $true) { $script:firstReply = $true; Write-AppLog "Engine answered" } }
  else { Reply $j.Id (@{ ok = $false; error = "The engine did not answer - see Activity"; text = "$text" } | ConvertTo-Json -Compress) }
 }
})
$timer.Start()

$actions = @{ state = "State"; adapters = "Adapters"; trunk = "Trunk"; normal = "Normal"; status = "Status"; saveShow = "SaveShow"; deleteShow = "DeleteShow"; savePrefs = "SavePrefs" }
function On-Message($raw) {
 $m = $raw | ConvertFrom-Json
 switch ($m.action) {
  "openFolder" { $r = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Here\engine.ps1" -Action ShowsDir -PayloadFile none | Where-Object { $_ -like "@@RESULT *" }
                 $dir = ($r.Substring(9) | ConvertFrom-Json).showsDir; Start-Process explorer.exe $dir; Reply $m.id "{}" }
  "importShow" { $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Filter = "Trunk Tool show (*.json)|*.json"; $d.Title = "Pick a show file to add"
                 if ($d.ShowDialog($form) -eq "OK") { Start-Engine $m.id "ImportShow" @{ path = $d.FileName } } else { Reply $m.id '{"text":"Import cancelled."}' } }
  default      { if ($actions.ContainsKey($m.action)) { Start-Engine $m.id $actions[$m.action] $m.data } else { Reply $m.id '{"text":"Unknown action"}' } }
 }
}

$wv.Add_CoreWebView2InitializationCompleted({
 param($sender, $e)
 try {
 if (-not $e.IsSuccess) { Show-Error "WebView2 could not start: $($e.InitializationException.Message)"; $form.Close(); return }
 Write-AppLog "WebView2 ready"
 $wv.CoreWebView2.Settings.AreDevToolsEnabled = $false
 $wv.CoreWebView2.Settings.IsStatusBarEnabled = $false
 $wv.CoreWebView2.Settings.AreDefaultContextMenusEnabled = $false
 $wv.CoreWebView2.Add_WebMessageReceived({ param($s, $a) try { On-Message ($a.TryGetWebMessageAsString()) } catch { Write-AppLog "Message error: $($_.Exception.Message)" } })
 $html = Get-Content "$Here\ui.html" -Raw -Encoding UTF8
 $wv.CoreWebView2.Add_NavigationCompleted({ param($s, $a) Write-AppLog "Page loaded (ok: $($a.IsSuccess))"; $script:navDone = $true })
 $wv.CoreWebView2.NavigateToString($html)
 Write-AppLog "Loading the page"
 } catch { Show-Error "Trunk Tool could not open its window:`n`n$($_.Exception.Message)"; $form.Close() }
})

# Release test: once the page has loaded and asked the engine for the shows, report what it sees and close
if ($Smoke) {
 $script:navDone = $false; $script:smokeTask = $null; $script:smokeStart = Get-Date
 $st = New-Object System.Windows.Forms.Timer; $st.Interval = 500
 $st.Add_Tick({
  try {
   if ((Get-Date) - $script:smokeStart -gt [TimeSpan]::FromSeconds(90)) { Set-Content $Smoke "FAIL timeout (page loaded: $script:navDone)"; $form.Close(); return }
   if (-not $script:navDone) { return }
   if (-not $script:smokeTask) { $script:smokeTask = $wv.CoreWebView2.ExecuteScriptAsync("JSON.stringify({shows:(window.S&&S.shows.length)||0,adapters:(window.S&&S.adapters.length)||0,version:(window.S&&S.version)||'',prefs:!!document.getElementById('prefsPage')})"); return }
   if (-not $script:smokeTask.IsCompleted) { return }
   $raw = $script:smokeTask.Result; $script:smokeTask = $null
   $r = $null; try { $r = ($raw | ConvertFrom-Json) | ConvertFrom-Json } catch { }
   if ($r -and $r.shows -gt 0) { Set-Content $Smoke "OK shows=$($r.shows) adapters=$($r.adapters) version=$($r.version) prefs=$($r.prefs)"; $form.Close() }
  } catch { Set-Content $Smoke "FAIL smoke: $($_.Exception.Message)"; $form.Close() }
 })
 $st.Start()
}
$form.Add_Shown({ Write-AppLog "Window shown, starting WebView2"; try { [void]$wv.EnsureCoreWebView2Async($null) } catch { Show-Error "WebView2 could not start:`n`n$($_.Exception.Message)" } })
[void][System.Windows.Forms.Application]::Run($form)
