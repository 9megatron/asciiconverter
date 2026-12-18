@echo off
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'node' -ArgumentList '\"%~dp0server.mjs\"' -WorkingDirectory '%~dp0' -WindowStyle Hidden"
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"%~dp0server.ps1\"' -WorkingDirectory '%~dp0' -WindowStyle Hidden"
)
