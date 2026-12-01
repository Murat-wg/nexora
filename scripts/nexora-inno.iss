; Nexora — Inno Setup 7 installer
;
; Varsayılan değerler betiğin olduğu dizine göre ayarlıdır. Derleme betiği
; (scripts/build-inno.js) sürümü ve yolları /D ile geçersiz kılar.
;
; Not: Bu kurulum NSIS çıktısının yanında ek bir seçenektir. electron-updater
; hattı NSIS artifact'lerini kullanmaya devam eder; bu .iss mevcut akışı
; değiştirmez.

#ifndef MyAppVersion
  #define MyAppVersion "1.3.0"
#endif

#ifndef SourceDir
  #define SourceDir "..\dist\win-unpacked"
#endif

#ifndef OutputDir
  #define OutputDir "..\dist"
#endif

#ifndef OutputBaseFilename
  #define OutputBaseFilename "NexoraSetup-" + MyAppVersion
#endif

#ifndef AssetsDir
  #define AssetsDir "..\assets"
#endif

#define MyAppName "Nexora"
#define MyAppPublisher "Nexora"
#define MyAppURL "https://github.com/Murat-wg/nexora"
#define MyAppExeName "Nexora.exe"

[Setup]
AppId={{6D3A9B24-8E71-4C0F-A5D2-1B9E7C4F8A30}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={localappdata}\Programs\Nexora
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
SetupIconFile={#AssetsDir}\icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName} {#MyAppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
MinVersion=10.0
CloseApplications=force
RestartIfNeededByRun=no
AllowNoIcons=yes
LanguageDetectionMethod=uilanguage

[Languages]
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"

[Tasks]
Name: "desktopicon"; Description: "Masaüstü simgesi oluştur"; GroupDescription: "Ek simgeler:"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\{#MyAppName} Kaldır"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Code]
const
  NexoraProgID = 'Nexora.File';
  NexoraExtensions =
    'exe,jpeg,jpg,png,mp3,mp4,pdf,doc,docx,xls,xlsx,ppt,pptx,' +
    'odt,ods,odp,rtf,csv,zip,jar,apk,crx,tar,tgz,gz,bz2,xz,7z,' +
    'rar,cab,iso,arj,lzh,lha';

procedure RemoveProgIDValue(RootKey: Integer; const SubKey: string);
begin
  if RegValueExists(RootKey, SubKey, NexoraProgID) then
    RegDeleteValue(RootKey, SubKey, NexoraProgID);
end;

procedure CleanOpenWithHive(RootKey: Integer);
var
  Rest, Ext: string;
  P: Integer;
begin
  Rest := NexoraExtensions;
  while Rest <> '' do
  begin
    P := Pos(',', Rest);
    if P > 0 then
    begin
      Ext := Copy(Rest, 1, P - 1);
      Rest := Copy(Rest, P + 1, Length(Rest) - P);
    end
    else
    begin
      Ext := Rest;
      Rest := '';
    end;
    try
      RemoveProgIDValue(RootKey,
        'Software\Classes\.' + Ext + '\OpenWithProgids');
    except
      // erişilemeyen hive veya eksik değer: yoksay
    end;
  end;
  try
    RegDeleteKeyIncludingSubkeys(RootKey, 'Software\Classes\' + NexoraProgID);
  except
    // HKLM için yönetici yetkisi yoksa yoksay
  end;
end;

procedure RegisterProgID(RootKey: Integer);
begin
  try
    RegWriteStringValue(RootKey, 'Software\Classes\' + NexoraProgID, '', 'Nexora dosyası');
    RegWriteStringValue(RootKey, 'Software\Classes\' + NexoraProgID + '\shell\open\command', '', '"' + ExpandConstant('{app}') + '\' + '{#MyAppExeName}' + '" "%1"');
    RegWriteStringValue(RootKey, 'Software\Classes\' + NexoraProgID + '\DefaultIcon', '', ExpandConstant('{app}') + '\' + '{#MyAppExeName}' + ',0');
  except
    // kayıt defteri erişilemezse yoksay
  end;
end;

procedure RegisterOpenWithHive(RootKey: Integer);
var
  Rest, Ext: string;
  P: Integer;
begin
  RegisterProgID(RootKey);
  Rest := NexoraExtensions;
  while Rest <> '' do
  begin
    P := Pos(',', Rest);
    if P > 0 then
    begin
      Ext := Copy(Rest, 1, P - 1);
      Rest := Copy(Rest, P + 1, Length(Rest) - P);
    end
    else
    begin
      Ext := Rest;
      Rest := '';
    end;
    try
      RegWriteStringValue(RootKey, 'Software\Classes\.' + Ext + '\OpenWithProgids', NexoraProgID, '');
    except
      // erişilemeyen hive veya eksik değer: yoksay
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    RegisterOpenWithHive(HKEY_CURRENT_USER);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    CleanOpenWithHive(HKEY_CURRENT_USER);
    CleanOpenWithHive(HKEY_LOCAL_MACHINE);
  end;
end;
