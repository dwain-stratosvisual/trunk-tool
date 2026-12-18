; Trunk Tool installer (Inno Setup 6). Built by GitHub Actions:
;   ISCC /DAppVersion=1.2.1 /DSourceDir="out\Trunk Tool" /DOutDir=out windows\installer.iss
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\out\Trunk Tool"
#endif
#ifndef OutDir
  #define OutDir "..\out"
#endif

[Setup]
AppId={{7C3E1F0A-5B2D-4E8C-9A61-2D4F8B7E0C35}
AppName=Trunk Tool
AppVersion={#AppVersion}
AppVerName=Trunk Tool {#AppVersion}
AppPublisher=Stratos Visual
AppPublisherURL=https://github.com/dwain-stratosvisual/trunk-tool
DefaultDirName={autopf}\Trunk Tool
DefaultGroupName=Trunk Tool
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutDir}
OutputBaseFilename=TrunkTool-Setup-{#AppVersion}
SetupIconFile=..\icon\icon.ico
UninstallDisplayIcon={app}\Trunk Tool.exe
UninstallDisplayName=Trunk Tool
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
CloseApplications=yes

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Shortcuts:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Trunk Tool"; Filename: "{app}\Trunk Tool.exe"
Name: "{autodesktop}\Trunk Tool"; Filename: "{app}\Trunk Tool.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Trunk Tool.exe"; Description: "Open Trunk Tool"; Flags: nowait postinstall skipifsilent shellexec

[UninstallRun]
; Stop the trunk auto-repair (your shows and settings are kept)
Filename: "{sys}\schtasks.exe"; Parameters: "/Delete /TN ""Trunk Tool repair"" /F"; Flags: runhidden; RunOnceId: "RemoveRepairTask"
