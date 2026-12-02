@echo off
rem Double-click on the dev PC: read-only SSH diagnosis. The script is copied to this PC first (an administrator
rem window does not get your NAS sign-in); its result is written to C:\MargoRenders\ssh-diagnose-result.txt.
copy /y "%~dp0ssh-diagnose.ps1" "%TEMP%\ssh-diagnose.ps1" >nul || (echo Could not read the script from the NAS. & pause & exit /b 1)
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoExit -NoProfile -ExecutionPolicy Bypass -File \"%TEMP%\ssh-diagnose.ps1\"'"
