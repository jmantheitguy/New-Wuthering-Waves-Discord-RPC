@echo off
setlocal
if "%~1"=="" (
    start "" "%~dp0WuWaPresence.exe"
    exit /b
)
if exist "%~dp0runtime\node.exe" (
    set "WUWA_PRESENCE_DATA_DIRECTORY=%LOCALAPPDATA%\WuWaPresence"
    "%~dp0runtime\node.exe" --disable-warning=ExperimentalWarning "%~dp0presence.mjs" %*
    exit /b
)
where node >nul 2>nul
if errorlevel 1 (
    echo Install Node.js 24 or later and reopen this launcher.
    pause
    exit /b 1
)
node --disable-warning=ExperimentalWarning "%~dp0presence.mjs" %*
if errorlevel 1 pause
