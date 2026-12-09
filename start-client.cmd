@echo off
cd /d "%~dp0"
call npm run dev:client -- --host 0.0.0.0
