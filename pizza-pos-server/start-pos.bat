@echo off
rem Pizza POS: starts the server and starts it again by itself if it ever stops or crashes.
rem Close this window (or run stop-pos.bat) to stop it.
title Pizza POS Server
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js LTS from nodejs.org, then run this again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo First run: installing the needed parts. The internet is needed this one time.
  call npm install --omit=dev
  if errorlevel 1 (
    echo Install failed. Check the internet and run this again.
    pause
    exit /b 1
  )
)
:loop
echo [%date% %time%] Starting Pizza POS server...
node server.js
echo [%date% %time%] Server stopped (code %errorlevel%). Starting again in 5 seconds...
timeout /t 5 /nobreak >nul
goto loop
