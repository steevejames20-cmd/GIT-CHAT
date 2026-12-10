@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules (
  call npm install --omit=dev
)
node scripts\host.js
pause
