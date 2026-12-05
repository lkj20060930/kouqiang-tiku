@echo off
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Python not found in PATH.
  echo Install Python 3, make sure "python" works in cmd, then run this again.
  pause
  exit /b 1
)

set "BIND=127.0.0.1"
if /i "%~1"=="lan" set "BIND=0.0.0.0"

echo ==================================================
echo   Quiz site:  http://localhost:8000
echo   Bind:       %BIND%
echo   Stop:       press Ctrl+C in this window
if /i "%~1"=="lan" echo   LAN access: enabled (open the port in firewall if needed)
echo ==================================================

start "" cmd /c "timeout /t 2 >nul & start http://localhost:8000"
python -m http.server 8000 --bind %BIND%
