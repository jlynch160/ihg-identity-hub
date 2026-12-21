@echo off
rem Builds and runs the IHG Identity Hub at http://localhost:4198 (demonstration mode unless .env.local says otherwise).
cd /d "%~dp0"
if not exist node_modules call npm install
call npm run build || exit /b 1
node server\dist\index.js
