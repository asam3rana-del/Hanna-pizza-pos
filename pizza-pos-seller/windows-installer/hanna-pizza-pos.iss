; Step 267: Hanna Pizza POS Setup (.exe) for Windows 10 / 11 (64-bit).
; Built by GitHub Actions (.github/workflows/windows-setup.yml) with Inno Setup 6:
;   ISCC /DAppVersion="Step 267" /DPayload="<folder with node\ and pizza-pos-server\>" /DOutSuffix="" hanna-pizza-pos.iss
; The payload already holds EVERYTHING: Node.js (node\node.exe) and the program with its parts (pizza-pos-server\node_modules),
; so the shop PC needs no internet and nothing else installed.
; What the .exe does: unpacks the payload to a temporary folder and runs pizza-pos-server\install-windows.js with that Node.js.
; install-windows.js does the real work (and is tested in test-installer.js):
;   new PC  -> program to C:\PizzaPOS\pizza-pos-server, Node.js to C:\PizzaPOS\node, start by itself when the PC turns on,
;              firewall for phones, PC stays awake, desktop + Start menu icon, starts the POS;
;   update  -> stops the POS, safety copy of the data, new program in (data and settings untouched), starts it again.
; Uninstall (Settings > Apps > Hanna Pizza POS): stops it and removes start-up, firewall rule and icons; the DATA STAYS in C:\PizzaPOS.

#ifndef AppVersion
  #define AppVersion "dev"
#endif
#ifndef Payload
  #define Payload "..\..\dist\payload"
#endif
#ifndef OutSuffix
  #define OutSuffix ""
#endif

[Setup]
AppId={{8C5D2E61-4B7A-4F0E-9C2A-6A1F3B9D7E21}
AppName=Hanna Pizza POS
AppVersion={#AppVersion}
AppVerName=Hanna Pizza POS ({#AppVersion})
AppPublisher=Hanna Solutions
AppPublisherURL=https://github.com/asam3rana-del
AppComments=Offline pizza shop point of sale. Hanna Software Series.
DefaultDirName={sd}\PizzaPOS
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\..\dist
OutputBaseFilename=HannaPizzaPOS-Setup{#OutSuffix}
SetupIconFile=setup.ico
UninstallDisplayIcon={app}\pizza-pos-server\pizza-pos.ico
UninstallDisplayName=Hanna Pizza POS
WizardStyle=modern
WizardImageFile=wizard.bmp,wizard-2x.bmp
WizardSmallImageFile=wizard-small.bmp,wizard-small-2x.bmp
Compression=lzma2/max
SolidCompression=yes
CloseApplications=no
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
WelcomeLabel1=Hanna Pizza POS
WelcomeLabel2=This puts Hanna Pizza POS on this computer: cashier, kitchen, waiters, riders, stock, cash and reports for your pizza shop.%n%nNo internet is needed. Everything it needs is inside this Setup.%n%nIf Hanna Pizza POS is already here, it is UPDATED: your orders, menu, staff and settings stay, and a safety copy is made first.
FinishedHeadingLabel=Hanna Pizza POS is ready
FinishedLabelNoIcons=Hanna Pizza POS is running and will start by itself whenever this computer turns on.%n%nOn this computer: the "Pizza POS" icon on the desktop.%nPhones and tablets on the shop Wi-Fi: see the address in C:\PizzaPOS\install-log.txt (http://192.168.x.x:3000).

[Files]
Source: "{#Payload}\*"; DestDir: "{tmp}\payload"; Flags: recursesubdirs createallsubdirs ignoreversion deleteafterinstall

[Run]
Filename: "http://localhost:3000/"; Description: "Open Hanna Pizza POS now"; Flags: postinstall shellexec nowait skipifsilent

[UninstallRun]
Filename: "{sys}\schtasks.exe"; Parameters: "/End /TN PizzaPOS"; Flags: runhidden; RunOnceId: "EndTask"
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\pizza-pos-server\stop-pos.ps1"""; Flags: runhidden; RunOnceId: "StopPos"
Filename: "{sys}\schtasks.exe"; Parameters: "/Delete /TN PizzaPOS /F"; Flags: runhidden; RunOnceId: "DeleteTask"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Pizza POS"""; Flags: runhidden; RunOnceId: "Firewall"

[UninstallDelete]
Type: files; Name: "{commondesktop}\Pizza POS.url"
Type: filesandordirs; Name: "{commonprograms}\Pizza POS"

[Code]
// After the files are unpacked: run install-windows.js with the Node.js that came inside this Setup.
procedure CurStepChanged(CurStep: TSetupStep);
var
  Res: Integer;
  NodeExe, Script, Params: String;
begin
  if CurStep = ssPostInstall then
  begin
    WizardForm.StatusLabel.Caption := 'Setting up Hanna Pizza POS (start-up, firewall, icons) and starting it...';
    NodeExe := ExpandConstant('{tmp}\payload\node\node.exe');
    Script := ExpandConstant('{tmp}\payload\pizza-pos-server\install-windows.js');
    Params := '"' + Script + '" --target "' + ExpandConstant('{app}') + '" --no-browser';
    if not Exec(NodeExe, Params, ExpandConstant('{tmp}\payload'), SW_HIDE, ewWaitUntilTerminated, Res) then
      MsgBox('Setup could not start its Node.js. Restart the PC and run this Setup again.', mbError, MB_OK)
    else if Res <> 0 then
      MsgBox('Setup did not finish (code ' + IntToStr(Res) + ').' #13#10#13#10 +
             'What happened is written in ' + ExpandConstant('{app}') + '\install-log.txt. ' +
             'If the POS was already installed, your data was not touched. Send that file to the seller if it happens again.', mbError, MB_OK);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
    MsgBox('Hanna Pizza POS is removed from start-up, the firewall and the desktop.' #13#10#13#10 +
           'Your data (orders, menu, staff, backups) is still in ' + ExpandConstant('{app}') + '. ' +
           'Delete that folder yourself only if you are sure you do not need it.', mbInformation, MB_OK);
end;
