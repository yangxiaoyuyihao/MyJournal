@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title My Journal
where python.exe >nul 2>&1
if errorlevel 1 (
  py -3 -X utf8 server.py %*
) else (
  python -X utf8 server.py %*
)
if errorlevel 1 pause
endlocal
