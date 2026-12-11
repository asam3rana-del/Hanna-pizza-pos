@echo off
rem Shows the last lines of today's (latest) server log.
cd /d "%~dp0"
powershell -NoProfile -Command "Get-ChildItem logs\*.log | Sort-Object Name | Select-Object -Last 1 | ForEach-Object { $_.FullName; Get-Content $_.FullName -Tail 40 }"
echo.
pause
