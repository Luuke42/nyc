@echo off
setlocal
set "PROJ_DIR=%~dp0"
if "%PROJ_DIR:~-1%"=="\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
set "GODOT_EXE=C:\Users\roese\Tools\Godot48\Godot_v4.8-stable_win64.exe"

if not exist "%GODOT_EXE%" (
    echo [ERROR] Godot 4.8 binary not found at: %GODOT_EXE%
    pause
    exit /b 1
)

start "" "%GODOT_EXE%" --path "%PROJ_DIR%" --xr-mode off %*
exit /b 0
