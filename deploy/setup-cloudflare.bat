@echo off
rem Double-click to set up, update or delete the Cloudflare environment.
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-cloudflare.ps1" %*
