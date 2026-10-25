; S88x.iss - Inno Setup 6 script. Built by build.ps1, which passes:
;   /DAppVersion=1.0.0 /DStageDir=<build\app> /DVendorDir=<vendor> /DSeedDump=<seed.dump>
;
; Silent install (for scripted/test installs):
;   S88x-Setup-1.0.0.exe /VERYSILENT /SUPPRESSMSGBOXES /ADMINUSER=admin /ADMINPASS=secret123 /PORT=3001 /PGPORT=5433 /FIREWALL=1
;
; Upgrade = run a newer setup over the old one (same AppId). Data in
; C:\ProgramData\S88x is never touched; the DB is backed up first and the upgrade
; is aborted if that backup fails.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef StageDir
  #define StageDir "build\app"
#endif
#ifndef VendorDir
  #define VendorDir "vendor"
#endif
#ifndef SeedDump
  #define SeedDump "seed\seed.dump"
#endif

[Setup]
; Constant AppId: a newer setup upgrades the existing install in place. NEVER change it.
AppId={{A3F1C2D4-6B7E-4F89-9A12-5D3E8C7B1F40}
AppName=S88x
AppVersion={#AppVersion}
AppPublisher=S88x
DefaultDirName={autopf}\S88x
DefaultGroupName=S88x
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputBaseFilename=S88x-Setup-{#AppVersion}
SetupIconFile=launcher\s88x.ico
UninstallDisplayIcon={app}\launcher\s88x.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
RestartApplications=no
UsePreviousAppDir=yes

[Files]
Source: "{#StageDir}\backend\*";        DestDir: "{app}\backend";  Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\frontend\*";       DestDir: "{app}\frontend"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#VendorDir}\pgsql\*";         DestDir: "{app}\pgsql";    Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#VendorDir}\nssm.exe";        DestDir: "{app}";          Flags: ignoreversion
Source: "{#SeedDump}";                  DestDir: "{app}\db";       Flags: ignoreversion
Source: "scripts\*.ps1";                DestDir: "{app}\scripts";  Flags: ignoreversion
Source: "launcher\*";                   DestDir: "{app}\launcher"; Flags: ignoreversion

[Icons]
Name: "{autodesktop}\S88x"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launcher\launch-app.vbs"""; IconFilename: "{app}\launcher\s88x.ico"; WorkingDir: "{app}\launcher"
Name: "{group}\S88x"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launcher\launch-app.vbs"""; IconFilename: "{app}\launcher\s88x.ico"; WorkingDir: "{app}\launcher"
Name: "{group}\Change S88x ports"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\set-ports.ps1"" -Prompt"; IconFilename: "{app}\launcher\s88x.ico"
Name: "{group}\Uninstall S88x"; Filename: "{uninstallexe}"

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\launcher\launch-app.vbs"""; Description: "Launch S88x"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
var
  AdminPage, PortsPage: TInputQueryWizardPage;
  NetPage: TInputOptionWizardPage;
  DataExists: Boolean;

function DataDir: String;
begin
  Result := ExpandConstant('{commonappdata}\S88x');
end;

function PsExe: String;
begin
  Result := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
end;

function RunPs(const ScriptName, Args: String): Integer;
var
  rc: Integer;
begin
  if not Exec(PsExe, '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\scripts\') + ScriptName + '" ' + Args,
              '', SW_HIDE, ewWaitUntilTerminated, rc) then
    rc := -1;
  Result := rc;
end;

procedure RunPsCommand(const Cmd: String);
var
  rc: Integer;
begin
  Exec(PsExe, '-NoProfile -ExecutionPolicy Bypass -Command "' + Cmd + '"', '', SW_HIDE, ewWaitUntilTerminated, rc);
end;

function FirewallRuleExists: Boolean;
var
  rc: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall show rule name="S88x Backend"', '', SW_HIDE, ewWaitUntilTerminated, rc) and (rc = 0);
end;

function IsValidPort(const S: String): Boolean;
var
  n: Integer;
begin
  n := StrToIntDef(S, -1);
  Result := (n >= 1024) and (n <= 65535);
end;

procedure InitializeWizard;
begin
  DataExists := FileExists(DataDir + '\pgdata\.restored');

  AdminPage := CreateInputQueryPage(wpSelectDir, 'Administrator account',
    'Create the first S88x administrator',
    'This account is used to sign in and to create further users.');
  AdminPage.Add('Login:', False);
  AdminPage.Add('Password (at least 8 characters):', True);
  AdminPage.Add('Repeat password:', True);
  AdminPage.Values[0] := ExpandConstant('{param:ADMINUSER|admin}');
  AdminPage.Values[1] := ExpandConstant('{param:ADMINPASS|}');
  AdminPage.Values[2] := ExpandConstant('{param:ADMINPASS|}');

  PortsPage := CreateInputQueryPage(AdminPage.ID, 'Network ports',
    'Choose the ports S88x listens on',
    'Change these only if the defaults clash with other software. They can be changed later from the Start menu.');
  PortsPage.Add('Web application port:', False);
  PortsPage.Add('Database port (localhost only):', False);
  PortsPage.Values[0] := ExpandConstant('{param:PORT|3001}');
  PortsPage.Values[1] := ExpandConstant('{param:PGPORT|5433}');

  NetPage := CreateInputOptionPage(PortsPage.ID, 'Network access',
    'Use S88x from other computers',
    'The web application can be opened from other PCs on your local network. The database is never exposed.',
    False, False);
  NetPage.Add('Allow other PCs on the local network to open S88x (adds a Windows Firewall rule)');
  if DataExists then
    NetPage.Values[0] := FirewallRuleExists
  else
    NetPage.Values[0] := (ExpandConstant('{param:FIREWALL|1}') <> '0');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := DataExists and ((PageID = AdminPage.ID) or (PageID = PortsPage.ID));
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  login: String;
begin
  Result := True;
  if CurPageID = AdminPage.ID then
  begin
    login := Trim(AdminPage.Values[0]);
    if (Length(login) < 3) or (Pos(' ', login) > 0) or (Pos('"', login) > 0) then
    begin
      MsgBox('The login must be at least 3 characters and contain no spaces or quotes.', mbError, MB_OK);
      Result := False;
    end
    else if Length(AdminPage.Values[1]) < 8 then
    begin
      MsgBox('The password must be at least 8 characters.', mbError, MB_OK);
      Result := False;
    end
    else if AdminPage.Values[1] <> AdminPage.Values[2] then
    begin
      MsgBox('The passwords do not match.', mbError, MB_OK);
      Result := False;
    end;
  end
  else if CurPageID = PortsPage.ID then
  begin
    if not (IsValidPort(PortsPage.Values[0]) and IsValidPort(PortsPage.Values[1])) then
    begin
      MsgBox('Ports must be numbers between 1024 and 65535.', mbError, MB_OK);
      Result := False;
    end
    else if PortsPage.Values[0] = PortsPage.Values[1] then
    begin
      MsgBox('The two ports must be different.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

{ Upgrade: stop the app, back up the database (abort if that fails), stop the database
  so program files can be replaced. Fresh installs skip all of this. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if DataExists and FileExists(ExpandConstant('{app}\scripts\backup-db.ps1')) then
  begin
    WizardForm.PreparingLabel.Caption := 'Backing up the S88x database...';
    RunPsCommand('Stop-Service S88xBackend -Force -ErrorAction SilentlyContinue');
    if RunPs('backup-db.ps1', '') <> 0 then
    begin
      RunPsCommand('Start-Service S88xBackend -ErrorAction SilentlyContinue');
      Result := 'The automatic database backup failed, so the upgrade was cancelled and nothing was changed.' + #13#10 +
                'Details: ' + DataDir + '\logs\install.log';
      Exit;
    end;
    RunPsCommand('Stop-Service S88xPostgres -Force -ErrorAction SilentlyContinue');
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  args, pwFile: String;
  rc: Integer;
begin
  if CurStep <> ssPostInstall then Exit;

  WizardForm.StatusLabel.Caption := 'Setting up the database...';
  if DataExists then
    args := ''
  else
  begin
    pwFile := ExpandConstant('{tmp}\s88x-admin.tmp');
    SaveStringToFile(pwFile, AdminPage.Values[1], False);
    args := '-BackendPort ' + PortsPage.Values[0] + ' -PgPort ' + PortsPage.Values[1] +
            ' -AdminLogin "' + Trim(AdminPage.Values[0]) + '" -AdminPasswordFile "' + pwFile + '"';
  end;
  rc := RunPs('init-db.ps1', args);
  DeleteFile(ExpandConstant('{tmp}\s88x-admin.tmp'));
  if rc <> 0 then
  begin
    MsgBox('Database setup failed (code ' + IntToStr(rc) + ').' + #13#10 + 'See ' + DataDir + '\logs\install.log', mbCriticalError, MB_OK);
    Abort;
  end;

  WizardForm.StatusLabel.Caption := 'Registering and starting services...';
  if NetPage.Values[0] then args := '-OpenFirewall' else args := '';
  rc := RunPs('register-services.ps1', args);
  if rc <> 0 then
  begin
    MsgBox('Service setup failed (code ' + IntToStr(rc) + ').' + #13#10 + 'See ' + DataDir + '\logs\install.log', mbCriticalError, MB_OK);
    Abort;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  args: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    args := '';
    { Default is No (also for silent uninstalls): data is only deleted on explicit request. }
    if MsgBox('Also delete the S88x database, configuration and backups?' + #13#10#13#10 +
              'Location: ' + DataDir + #13#10 +
              'Choose No to keep your data (recommended if you plan to reinstall).',
              mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      args := '-DeleteData';
    RunPs('uninstall-cleanup.ps1', args);
  end;
end;
