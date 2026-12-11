@echo off
rem Run this ONE time: right-click > "Run as administrator".
rem It makes the POS start by itself whenever this PC turns on (no login needed), keeps the PC awake,
rem and opens the firewall for phones and tablets on the shop network.
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
rem Step 267: Node.js brought by the Setup (.exe) in ..\node\ counts too
if exist "%~dp0..\node\node.exe" goto havenode
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js LTS from nodejs.org first.
  pause
  exit /b 1
)
:havenode
if not exist node_modules (
  echo Installing the needed parts. The internet is needed this one time.
  call npm install --omit=dev
  if errorlevel 1 (
    echo Install failed. Check the internet and run this again.
    pause
    exit /b 1
  )
)

schtasks /Create /TN "PizzaPOS" /TR "\"%~dp0start-pos.bat\"" /SC ONSTART /RU SYSTEM /RL HIGHEST /F
if errorlevel 1 (
  echo Could not create the startup task.
  pause
  exit /b 1
)

netsh advfirewall firewall delete rule name="Pizza POS" >nul 2>&1
netsh advfirewall firewall add rule name="Pizza POS" dir=in action=allow protocol=TCP localport=3000 profile=private,domain >nul

powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

schtasks /Run /TN "PizzaPOS" >nul
echo.
echo Starting the server, please wait...
timeout /t 8 /nobreak >nul
curl -s http://localhost:3000/api/health && (echo. & echo. & echo DONE. The POS now starts by itself when this PC turns on.) || (echo. & echo The server did not answer yet. Run check-pos.bat in a minute, or show-log.bat to see why.)
echo.
pause
