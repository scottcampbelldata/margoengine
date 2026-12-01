@echo off
rem The render runner in the signed-in desktop session (docs/shots.md, Render queue): double-click this file, or a
rem shortcut to it, once after signing in. It watches the checkout's .lane\queue for jobs lanes submit over SSH
rem (tools/shot/queue.mjs submit) and renders them with the desktop's GPU session and network drives. Its settings
rem (the NAS Renders folder and the rest) come from %USERPROFILE%\margo-runner-env.cmd when that file exists:
rem   set MARGO_RENDERS=\\nas\share\Renders
rem   set MARGO_SHOT_OUT=\\nas\share\Renders\shots
rem   set MARGO_FFMPEG=C:\Tools\ffmpeg\bin\ffmpeg.exe
rem The runner exits when the checkout moves to new code; this window starts it again on the new code at once.
rem Close the window to stop it.
title Margo render runner
cd /d "%~dp0..\.."
if exist "%USERPROFILE%\margo-runner-env.cmd" call "%USERPROFILE%\margo-runner-env.cmd"
:again
node tools\shot\queue.mjs run --watch
if %errorlevel% neq 0 (
  echo The runner stopped with code %errorlevel%. Press a key to start it again, or close this window.
  pause >nul
)
timeout /t 5 /nobreak >nul
goto again
