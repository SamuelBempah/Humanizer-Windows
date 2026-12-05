; Optional installer. PrivilegesRequired=lowest => installs for the current user only, no admin prompt.
[Setup]
AppName=Humanizer
AppVersion=2.1
DefaultDirName={autopf}\Humanizer
DefaultGroupName=Humanizer
PrivilegesRequired=lowest
OutputBaseFilename=Humanizer-Setup
OutputDir=Output
Compression=lzma2
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\Humanizer.exe
[Files]
Source: "dist\Humanizer.exe"; DestDir: "{app}"
Source: "dist\humanizer-cli.exe"; DestDir: "{app}"
[Icons]
Name: "{autoprograms}\Humanizer"; Filename: "{app}\Humanizer.exe"
Name: "{autodesktop}\Humanizer"; Filename: "{app}\Humanizer.exe"
