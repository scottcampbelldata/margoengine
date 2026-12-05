@echo off
rem One-time setup of the Margo render runner on the dev PC (docs/shots.md, "Render queue"). Run it signed in as
rem yourself; it needs no administrator rights. It:
rem   1. clones the engine into %SystemDrive%\Development\Projects\margoengine-runner (only the first time),
rem   2. points renders at C:\MargoRenders (copied to the NAS by the "Margo copy to NAS" task) and assets at the NAS
rem      library (MARGO_ASSET_LIBRARY),
rem   3. adds a shortcut to your Startup folder so the runner starts every time you sign in,
rem   4. starts the runner now in its own window (leave that window open; closing it stops the runner).
rem From then on renders run in your desktop session, one at a time, instead of in the SSH session that kept
rem running out of room.
setlocal
set "CO=%SystemDrive%\Development\Projects\margoengine-runner"
if not exist "%CO%\.git" (
  echo Cloning the engine into %CO% ...
  git clone https://github.com/scottcampbelldata/margoengine.git "%CO%" || (echo Clone failed. & pause & exit /b 1)
)
rem Bring an existing checkout to main (the old start script looped on "Aborting" when its pull failed).
git -C "%CO%" fetch -q origin main && git -C "%CO%" reset -q --hard FETCH_HEAD || (echo Could not bring %CO% to main. & pause & exit /b 1)
if not exist "C:\MargoRenders" mkdir "C:\MargoRenders"
> "%USERPROFILE%\margo-runner-env.cmd" echo set "MARGO_RENDERS=C:\MargoRenders"
>> "%USERPROFILE%\margo-runner-env.cmd" echo set "MARGO_SHOT_OUT=C:\MargoRenders\shots"
rem Jobs come in through a folder on the NAS (<NAS root>\Margo Engine\jobs, the root read from tools\nas.json, see
rem tools/nas/README.md), so lanes submit from the laptop without SSH.
for /f "usebackq delims=" %%r in (`powershell -NoProfile -Command "(Get-Content C:\MargoRenders\tools\nas.json -Raw | ConvertFrom-Json).root"`) do set "NASROOT=%%r"
if not defined NASROOT (echo No NAS root: write C:\MargoRenders\tools\nas.json first ^(tools/nas/README.md^). & pause & exit /b 1)
>> "%USERPROFILE%\margo-runner-env.cmd" echo set "MARGO_JOBS=%NASROOT%\Margo Engine\jobs"
rem Assets: the NAS library is the one asset folder (tools/render-pc/README.md). The page server and the runner's
rem baseline hashes both read MARGO_ASSET_LIBRARY, so a local copy can no longer be rendered by mistake.
set "LIBRARY=%NASROOT%\YouTube Assets\Blender\blender-library"
if not exist "%LIBRARY%\" (echo The NAS asset library %LIBRARY% is not reachable. & pause & exit /b 1)
>> "%USERPROFILE%\margo-runner-env.cmd" echo set "MARGO_ASSET_LIBRARY=%LIBRARY%"
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup')+'\Margo render runner.lnk'); $s.TargetPath='%CO%\tools\shot\runner-start.cmd'; $s.WorkingDirectory='%CO%'; $s.Save()"
echo Startup shortcut added. Starting the runner...
start "Margo render runner" "%CO%\tools\shot\runner-start.cmd"
echo.
echo Done. Leave the "Margo render runner" window open.
pause
