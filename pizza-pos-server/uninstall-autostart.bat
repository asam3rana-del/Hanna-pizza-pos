@echo off
rem Removes automatic start (run as administrator). Your data is not touched.
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
schtasks /End /TN "PizzaPOS" >nul 2>&1
schtasks /Delete /TN "PizzaPOS" /F
netsh advfirewall firewall delete rule name="Pizza POS" >nul 2>&1
echo Automatic start removed. (Sleep settings were not changed back.)
pause
