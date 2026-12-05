; Absolute Cinema for Windows: a normal per-user installer (no admin rights needed).
; Built by .github/workflows/desktop.yml from the assembled "pkg\Absolute Cinema" folder.
#define AppName "Absolute Cinema"
#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif

[Setup]
AppId={{6C1E8A0B-3D7F-4E2B-9A51-AB50C1E7A001}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=Absolute Cinema
DefaultDirName={localappdata}\Programs\Absolute Cinema
DefaultGroupName=Absolute Cinema
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\out
OutputBaseFilename=AbsoluteCinema-Setup
SetupIconFile=..\tools\absolute-cinema.ico
UninstallDisplayIcon={app}\AbsoluteCinema.exe
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "hebrew"; MessagesFile: "compiler:Languages\Hebrew.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\pkg\Absolute Cinema\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Absolute Cinema"; Filename: "{app}\AbsoluteCinema.exe"; IconFilename: "{app}\tools\absolute-cinema.ico"
Name: "{autodesktop}\Absolute Cinema"; Filename: "{app}\AbsoluteCinema.exe"; IconFilename: "{app}\tools\absolute-cinema.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\AbsoluteCinema.exe"; Description: "{cm:LaunchProgram,Absolute Cinema}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\dist.old"
Type: filesandordirs; Name: "{app}\dist.new"
