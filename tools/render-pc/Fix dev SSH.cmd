@echo off
rem Double-click on the dev PC: repairs SSH for the lanes (asks before each step, runs as administrator).
rem The script is copied to this PC first: an administrator window does not get your NAS sign-in.
copy /y "%~dp0fix-dev-ssh.ps1" "%TEMP%\fix-dev-ssh.ps1" >nul || (echo Could not read the script from the NAS. & pause & exit /b 1)
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoExit -NoProfile -ExecutionPolicy Bypass -File \"%TEMP%\fix-dev-ssh.ps1\"'"
