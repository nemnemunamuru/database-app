#define MyAppName "Laser Experiment Database"
#define MyAppExeName "LaserExperimentDatabase.exe"
#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif

[Setup]
AppId={{CAD0C227-4BD5-4D17-B9B1-3FA74E7107EF}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=Laser Experiment Database
DefaultDirName={autopf}\LaserExperimentDatabase
DefaultGroupName={#MyAppName}
OutputDir=..\release
OutputBaseFilename=LaserExperimentDatabase_Setup_{#MyAppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\{#MyAppExeName}

[Files]
Source: "..\dist\LaserExperimentDatabase\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Launch {#MyAppName}"; Flags: nowait postinstall skipifsilent