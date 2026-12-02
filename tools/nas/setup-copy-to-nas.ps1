# One-time setup for "Margo copy to NAS". Double-click "Set up Margo copy to NAS.cmd" (it asks to run as
# administrator). It checks your account can reach the NAS, creates the scheduled task under your account
# (Windows asks for your password), runs it once and shows the log.
$ErrorActionPreference = 'Continue'
$nas = (Get-Content "$PSScriptRoot\nas.json" -Raw | ConvertFrom-Json).root   # write nas.json first (see README.md)
$share = '\\' + (($nas.TrimStart('\') -split '\\')[0..1] -join '\')
$task = 'Margo copy to NAS'
$me = "$env:USERDOMAIN\$env:USERNAME"
Write-Host "Setting up '$task' for $me" -ForegroundColor Cyan

Write-Host "`n1. Checking this account can reach the NAS..."
if (-not (Test-Path $nas)) {
  Write-Host "   Not reachable yet. Enter your NAS login when asked (it is saved for this account)." -ForegroundColor Yellow
  net use $share /persistent:yes /savecred
}
if (Test-Path $nas) { Write-Host "   OK: $nas" -ForegroundColor Green }
else { Write-Host "   Still can't reach $nas. Fix the NAS login, then run this again." -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

Write-Host "`n2. Creating the task (enter your WINDOWS password when asked, not your PIN)..."
schtasks /Create /TN $task /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\MargoRenders\tools\copy-to-nas.ps1" /SC MINUTE /MO 5 /RU $me /RP /F
if ($LASTEXITCODE -ne 0) { Write-Host "   Creating the task failed (exit $LASTEXITCODE)." -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }

Write-Host "`n3. Test: queueing a small file and running the task once..."
$probe = 'C:\MargoRenders\copy-to-nas-test.txt'
Set-Content $probe "Margo copy to NAS test $(Get-Date -Format s)"
& C:\MargoRenders\tools\send-to-nas.ps1 $probe 'Margo Engine\copy-to-nas-test' | Out-Null
schtasks /Run /TN $task | Out-Null
Start-Sleep -Seconds 15
Remove-Item $probe -ErrorAction SilentlyContinue
Write-Host "`nLast lines of C:\MargoRenders\copy-to-nas.log:"
if (Test-Path C:\MargoRenders\copy-to-nas.log) { Get-Content C:\MargoRenders\copy-to-nas.log -Tail 5 } else { Write-Host '   (no log yet - wait a minute and look again)' }
if (Test-Path "$nas\Margo Engine\copy-to-nas-test\copy-to-nas-test.txt") { Write-Host "`nWorking: the test file reached the NAS." -ForegroundColor Green }
else { Write-Host "`nThe test file has not reached the NAS yet; tell Claude what the log says." -ForegroundColor Yellow }
Read-Host "`nPress Enter to close"
