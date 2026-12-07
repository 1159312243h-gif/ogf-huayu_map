@echo off
setlocal
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is required. Install Node.js 24 LTS, then run this file again.
  pause
  exit /b 1
)
node "%~dp0scripts\update-online-data.mjs" %*
set "huayu_update_exit=%errorlevel%"
if "%~1"=="" pause
exit /b %huayu_update_exit%
