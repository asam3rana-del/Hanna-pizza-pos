@echo off
rem Is the POS server running?
curl -s http://localhost:3000/api/health && (echo. & echo The POS server is RUNNING.) || (echo The POS server is NOT answering. Run show-log.bat to see why, or start-pos.bat.)
echo.
pause
