<#
  Builds the Windows app folder "Trunk Tool" (Trunk Tool.exe + app\). Used by GitHub Actions; also works on any PC with the .NET SDK.
    pwsh windows\Build_Windows_App.ps1 -Version 1.2.0 -Out "out\Trunk Tool"
  Run "python build.py" first so windows\ui.html is up to date.
#>
param([string]$Version = "0.0.0", [string]$Out = "out\Trunk Tool")
$ErrorActionPreference = "Stop"
$repo = Split-Path $PSScriptRoot
if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
dotnet publish "$PSScriptRoot\TrunkTool\TrunkTool.csproj" -c Release -o $Out "-p:Version=$Version" --nologo
if ($LASTEXITCODE) { throw "dotnet publish failed" }
Get-ChildItem $Out -Include *.pdb, Microsoft.Web.WebView2.Wpf.dll -Recurse | Remove-Item -Force
Copy-Item "$Out\runtimes\win-x64\native\WebView2Loader.dll" $Out -Force
$app = New-Item -ItemType Directory "$Out\app\shows" -Force | Split-Path
(Get-Content "$PSScriptRoot\engine.ps1" -Raw) -replace '__VERSION__', $Version | Set-Content "$app\engine.ps1" -Encoding utf8BOM
Copy-Item "$PSScriptRoot\ui.html", "$PSScriptRoot\Trunk_Mode.bat", "$PSScriptRoot\Normal_Mode.bat", "$repo\icon\icon.ico" $app
Get-ChildItem "$repo\shows" -Filter *.json | Copy-Item -Destination "$app\shows"
Write-Host "Built $Out"
