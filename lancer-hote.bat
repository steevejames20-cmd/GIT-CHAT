@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not "%~1"=="" set PORT=%~1
if not exist node_modules (
  call npm install --omit=dev --allow-scripts=bcrypt,better-sqlite3
)
node scripts\host.js --open
pause
