@echo off
rem Step 259: makes the offline Setup zip for a shop (internet needed on THIS PC). Needs Node.js 22+.
cd /d "%~dp0"
node make-installer.js %*
pause
