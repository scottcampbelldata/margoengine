@echo off
rem The render runner in the signed-in desktop session (docs/shots.md, Render queue). Started at sign-in by a shortcut
rem in the Startup folder; its browsers get the desktop's GPU and it writes to the NAS drive mapped at sign-in.
rem It renders from a checkout of its own (MARGO_RUNNER_CHECKOUT, default margoengine-runner beside this one), cloned
rem here the first time and brought to main, installed and built before every start: no lane's checkout is touched.
rem Lanes submit jobs over SSH (another account) into MARGO_JOBS (default C:\MargoJobs), which this script makes and
rem opens to that account (MARGO_JOBS_SUBMITTER, default scott) with modify rights.
rem Defaults, each kept when already set (or set in %USERPROFILE%\margo-runner-env.cmd, read first):
rem   MARGO_RENDERS=Y:\Channel-Films\Renders   films (film.mjs caches)
rem   MARGO_SHOT_OUT=%MARGO_RENDERS%\shots     single shots
rem When main moves the runner exits between jobs, and this window brings its checkout to main and starts it again.
rem Close the window to stop it.
title Margo render runner
set "HERE=%~dp0..\.."
if exist "%USERPROFILE%\margo-runner-env.cmd" call "%USERPROFILE%\margo-runner-env.cmd"
if not defined MARGO_RENDERS set "MARGO_RENDERS=Y:\Channel-Films\Renders"
if not defined MARGO_SHOT_OUT set "MARGO_SHOT_OUT=%MARGO_RENDERS%\shots"
if not defined MARGO_JOBS set "MARGO_JOBS=C:\MargoJobs"
if not defined MARGO_JOBS_SUBMITTER set "MARGO_JOBS_SUBMITTER=scott"
if not defined MARGO_RUNNER_CHECKOUT set "MARGO_RUNNER_CHECKOUT=%HERE%\..\margoengine-runner"
if not exist "%MARGO_JOBS%" mkdir "%MARGO_JOBS%"
icacls "%MARGO_JOBS%" /grant "%MARGO_JOBS_SUBMITTER%:(OI)(CI)M" >nul
if not exist "%MARGO_RUNNER_CHECKOUT%\.git" (
  for /f "delims=" %%u in ('git -C "%HERE%" remote get-url origin') do git clone "%%u" "%MARGO_RUNNER_CHECKOUT%"
)
cd /d "%MARGO_RUNNER_CHECKOUT%"
:again
echo %date% %time% bringing the runner's checkout to main
rem The checkout is the runner's own: the build rewrites generated files in it, so a pull would stop with "Aborting"
rem and the runner would loop on old code. Reset it to main instead.
git fetch -q origin main
git reset -q --hard FETCH_HEAD
call npm ci --no-audit --no-fund --loglevel=error
rem The build prints its failures here; a failing size gate still leaves the packages built, so the runner goes on.
node scripts\build-modern.js --precompiled
node tools\shot\runner.mjs --queue "%MARGO_JOBS%" --follow-origin
if %errorlevel% neq 0 (
  echo The runner stopped with code %errorlevel%. Press a key to start it again, or close this window.
  pause >nul
)
timeout /t 5 /nobreak >nul
goto again
