@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"
title QScode - 小参数模型本地汇总
set "PORT=11520"
set "OLLAMA_HOST=127.0.0.1:11530"
set "OLLAMA_BASE=http://127.0.0.1:11530"
set "OLLAMA_EXE=%~dp0ollama\ollama.exe"
set "UI_MODE=desktop"

set "OLLAMA_MODELS=%~dp0models"
if exist "%~dp0models_dir.txt" for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Content -LiteralPath '%~dp0models_dir.txt' -Encoding UTF8 -TotalCount 1"`) do set "OLLAMA_MODELS=%%i"

if not exist "%OLLAMA_EXE%" goto bootstrap
if not exist "%~dp0runtime\node.exe" goto bootstrap
goto ready

:bootstrap
echo.
echo [QScode] 首次运行，需要下载 Node 运行时与 Ollama（约 1 GB，仅一次）。
echo           下载源为 nodejs.org 和 github.com，请保持网络畅通。
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\bootstrap.ps1"
if errorlevel 1 goto broken

:ready
netstat -ano | findstr /C:":11530" | findstr /C:"LISTENING" >nul
if not errorlevel 1 goto ollama_ok
start "" /b "%OLLAMA_EXE%" serve
set /a n=0
:wait
ping -n 2 127.0.0.1 >nul
set /a n+=1
netstat -ano | findstr /C:":11530" | findstr /C:"LISTENING" >nul
if not errorlevel 1 goto ollama_ok
if %n% geq 60 goto ollama_ok
goto wait
:ollama_ok
"%~dp0runtime\node.exe" "%~dp0web\server.js"
exit /b 0

:broken
echo [错误] 启动失败：运行时不完整或下载中断。
echo        可手动重试：右键 启动.bat -^> 以管理员身份运行，或执行
echo        powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
pause >nul
exit /b 1
