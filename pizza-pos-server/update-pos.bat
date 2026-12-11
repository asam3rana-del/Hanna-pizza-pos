@echo off
REM Step 254: put THIS (new) version into the shop's POS folder. Stop the POS first (stop-pos.bat).
REM Usage: double-click, then type the shop's folder; or: update-pos.bat "C:\pizza-pos\pizza-pos-server"   (add --undo to go back)
setlocal
set "TARGET=%~1"
if "%TARGET%"=="" set /p TARGET=Shop POS folder (e.g. C:\pizza-pos\pizza-pos-server): 
set "TARGET=%TARGET:"=%"
set "NODE=node"
if exist "%TARGET%\..\node\node.exe" set "NODE=%TARGET%\..\node\node.exe"
"%NODE%" "%~dp0apply-update.js" "%TARGET%" %2
pause
