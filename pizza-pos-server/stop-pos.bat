@echo off
rem Stops the POS server (also stops the automatic restart). Run as administrator if it was installed with install-autostart.bat.
schtasks /End /TN "PizzaPOS" >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-pos.ps1"
echo Stopped. Start it again with start-pos.bat (or restart the PC if auto-start is installed).
pause
