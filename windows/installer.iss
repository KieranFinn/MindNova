; 装到当前用户名下，不需要管理员权限；对话在用户目录里，卸载和升级都不会动它
[Setup]
AppId={{6E0D9A44-6B0C-4C53-9C1E-DEEB2B8A5F10}
AppName=MindNova
AppVersion={#AppVersion}
AppPublisher=KieranFinn
DefaultDirName={localappdata}\Programs\MindNova
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
OutputBaseFilename=MindNova-Windows
SetupIconFile=AppIcon.ico
UninstallDisplayIcon={app}\MindNova.exe
Compression=lzma2
SolidCompression=yes
CloseApplications=yes

[InstallDelete]
Type: filesandordirs; Name: "{app}\*"
; 改名前的图标，指向的程序已经没有了
Type: files; Name: "{userdesktop}\DeepMind Query.lnk"
Type: files; Name: "{userprograms}\DeepMind Query.lnk"

[Files]
Source: "..\build\windows\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{userdesktop}\MindNova"; Filename: "{app}\MindNova.exe"
Name: "{userprograms}\MindNova"; Filename: "{app}\MindNova.exe"

[Run]
Filename: "{app}\MindNova.exe"; Description: "现在打开"; Flags: nowait postinstall skipifsilent
; 应用自己更新时是安静地装，装完直接打开新版
Filename: "{app}\MindNova.exe"; Flags: nowait skipifnotsilent; Check: Updating

[Code]
function Updating: Boolean;
begin
  Result := ExpandConstant('{param:UPDATE|0}') = '1';
end;
