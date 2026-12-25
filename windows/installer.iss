; 装到当前用户名下，不需要管理员权限；对话在用户目录里，卸载和升级都不会动它
[Setup]
AppId={{6E0D9A44-6B0C-4C53-9C1E-DEEB2B8A5F10}
AppName=DeepMind Query
AppVersion={#AppVersion}
AppPublisher=KieranFinn
DefaultDirName={localappdata}\Programs\DeepMind Query
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
OutputBaseFilename=DeepMind-Query-Windows
SetupIconFile=AppIcon.ico
UninstallDisplayIcon={app}\DeepMind Query.exe
Compression=lzma2
SolidCompression=yes
CloseApplications=yes

[InstallDelete]
Type: filesandordirs; Name: "{app}\*"

[Files]
Source: "..\build\windows\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{userdesktop}\DeepMind Query"; Filename: "{app}\DeepMind Query.exe"
Name: "{userprograms}\DeepMind Query"; Filename: "{app}\DeepMind Query.exe"

[Run]
Filename: "{app}\DeepMind Query.exe"; Description: "现在打开"; Flags: nowait postinstall skipifsilent
; 应用自己更新时是安静地装，装完直接打开新版
Filename: "{app}\DeepMind Query.exe"; Flags: nowait skipifnotsilent; Check: Updating

[Code]
function Updating: Boolean;
begin
  Result := ExpandConstant('{param:UPDATE|0}') = '1';
end;
