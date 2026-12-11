@echo off
rem Step 259: Pizza POS setup. Double-click. Works without internet (Node.js and the needed parts are in this folder).
rem Already installed? It updates instead: your data and settings stay, a safety copy is made first.
title Pizza POS Setup
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo Asking for administrator permission...
  powershell -NoProfile -Command "Start-Process -Verb RunAs -FilePath '%~f0'"
  exit /b
)
set "NODE="
set "MSI="
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 goto nonode
set "NODE=node"
goto install

:nonode
for %%M in ("%~dp0node-*.msi") do set "MSI=%%~fM"
if not defined MSI goto nomsi
echo Installing Node.js (one time, about 1 minute)...
msiexec /i "%MSI%" /qn /norestart
if errorlevel 1 goto msifail
set "NODE=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODE%" goto msifail
goto install

:nomsi
echo Node.js 22 or newer is needed and is not in this Setup folder.
echo Install "Node.js LTS" from https://nodejs.org (the page opens now), then double-click INSTALL.bat again.
start "" https://nodejs.org
pause
exit /b 1

:msifail
echo Node.js could not be installed. Restart the PC and double-click INSTALL.bat again.
pause
exit /b 1

:install
"%NODE%" "%~dp0pizza-pos-server\install-windows.js" %*
echo.
pause
