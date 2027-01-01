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

"%NODE%" server.js --open %*
echo.
echo Server stopped. Press any key to close this window.
pause >nul
