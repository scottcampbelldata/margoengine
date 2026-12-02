@echo off
rem Double-click on the dev PC: shows the lanes' leftover folders with sizes and deletes them after you say yes.
rem The script is copied to this PC first: an administrator window does not get your NAS sign-in.
copy /y "%~dp0clean-dev-drive.ps1" "%TEMP%\clean-dev-drive.ps1" >nul || (echo Could not read the script from the NAS. & pause & exit /b 1)
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoExit -NoProfile -ExecutionPolicy Bypass -File \"%TEMP%\clean-dev-drive.ps1\"'"
