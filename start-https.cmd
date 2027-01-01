@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if exist ".node\node.exe" (
    set "NODE=.node\node.exe"
) else (
    where node >nul 2>nul
    if errorlevel 1 (
        if exist "%USERPROFILE%\voicechat\.node\node.exe" (
            set "NODE=%USERPROFILE%\voicechat\.node\node.exe"
        ) else (
            echo [error] Node.js 18+ not found.
            echo Install Node.js, or copy voicechat\.node to this folder.
            pause
            exit /b 1
        )
    ) else (
        set "NODE=node"
    )
)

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