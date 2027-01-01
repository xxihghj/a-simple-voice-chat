@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if exist ".node\node.exe" (set "NODE=.node\node.exe") else (set "NODE=node")
where "%NODE%" >nul 2>nul
if errorlevel 1 if exist "%USERPROFILE%\voicechat\.node\node.exe" set "NODE=%USERPROFILE%\voicechat\.node\node.exe"

if not exist "cert.pem" goto nocert
if not exist "key.pem" goto nocert

"%NODE%" server.js --tls --cert cert.pem --key key.pem --open %*
echo.
echo Server stopped. Press any key to close this window.
pause >nul
exit /b 0

:nocert
echo [error] cert.pem / key.pem not found.
echo Generate them first:
echo     "%NODE%" scripts\gen-cert.js --host localhost,127.0.0.1,YOUR_LAN_IP
echo.
pause
exit /b 1
