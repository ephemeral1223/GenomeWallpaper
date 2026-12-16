@echo off
where node >nul 2>nul
if errorlevel 1 (
  echo Browser preview requires Node.js 22 or later. The Windows portable edition includes its own runtime.
  pause
  exit /b 1
)
node "%~dp0serve-preview.mjs" --open
pause
