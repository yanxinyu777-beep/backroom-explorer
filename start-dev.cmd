@echo off
cd /d "%~dp0"
start "" cmd /k start-server.cmd
start "" cmd /k start-client.cmd
