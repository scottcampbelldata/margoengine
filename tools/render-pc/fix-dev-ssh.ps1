# Fix SSH on the dev PC when every connection is reset (run by "Fix dev SSH.cmd", as administrator).
# Cause: the lanes' SSH account ("scott") runs everything in Windows session 0, whose small desktop heap runs out when
# too many leftover processes (headless Chrome, node, PowerShell, conhost) pile up; new SSH logins then fail.
# Steps, each asking first: 1) show what is running, 2) end the SSH account's leftovers while keeping the film
# render job and its children, 3) restart the SSH service, 4) enlarge the session-0 desktop heap (after a reboot).
$ErrorActionPreference = 'Continue'
function Ask($q) { (Read-Host "$q [y/n]") -match '^[yY]' }

Write-Host "1. What is running" -ForegroundColor Cyan
Write-Host "   (reading every process and its owner, a few seconds)"
$all = Get-CimInstance Win32_Process
$owner = @{}
# One call for all owners (needs administrator, which this window has): far faster than asking each process.
foreach ($p in Get-Process -IncludeUserName -EA SilentlyContinue) { if ($p.UserName) { $owner[[int]$p.Id] = ($p.UserName -split '\\')[-1] } }
$mine = $all | Where-Object { $owner[[int]$_.ProcessId] -eq 'scott' }
Write-Host ("   SSH account processes: {0}" -f @($mine).Count)
$mine | Group-Object Name | Sort-Object Count -Descending | Select-Object -First 12 | ForEach-Object { "     {0,-22} {1}" -f $_.Name, $_.Count }

# Keep every render job (powershell running a job*.ps1 under C:\MargoRenders) and all its descendants.
$keep = New-Object 'System.Collections.Generic.HashSet[int]'
$roots = $all | Where-Object { $_.CommandLine -match 'MargoRenders\\.*job\d*\.ps1' }
foreach ($r in $roots) { [void]$keep.Add([int]$r.ProcessId) }
do {
  $added = 0
  foreach ($p in $all) { if ($keep.Contains([int]$p.ParentProcessId) -and $keep.Add([int]$p.ProcessId)) { $added++ } }
} while ($added -gt 0)
Write-Host ("   Render job processes kept: {0}" -f $keep.Count)
foreach ($r in $roots) { Write-Host "     job: $($r.CommandLine)" }
$log = Get-ChildItem 'C:\MargoRenders\Last Train' -Filter 'job*.log' -EA SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($log) { Write-Host "   Newest job log $($log.Name), last lines:"; Get-Content $log.FullName -Tail 4 | ForEach-Object { "     $_" } }

$leftovers = $mine | Where-Object { -not $keep.Contains([int]$_.ProcessId) -and $_.Name -in 'chrome.exe','node.exe','powershell.exe','pwsh.exe','conhost.exe','cmd.exe','ffmpeg.exe','blender.exe','python.exe' }
Write-Host "`n2. Leftovers from the SSH account (not the render job): $(@($leftovers).Count)" -ForegroundColor Cyan
if (@($leftovers).Count -and (Ask "   End these $(@($leftovers).Count) processes?")) {
  foreach ($p in $leftovers) { Stop-Process -Id $p.ProcessId -Force -EA SilentlyContinue }
  Write-Host "   Ended." -ForegroundColor Green
}

Write-Host "`n3. SSH service" -ForegroundColor Cyan
Get-Service sshd | ForEach-Object { "   sshd is $($_.Status)" }
if (Ask "   Restart the SSH service? (open SSH sessions drop; the render job keeps running)") {
  Restart-Service sshd -Force; Start-Sleep 3; Get-Service sshd | ForEach-Object { "   sshd is now $($_.Status)" }
}

Write-Host "`n4. Session-0 desktop heap (stops this happening again; takes effect after the next reboot)" -ForegroundColor Cyan
$k = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\SubSystems'
$w = (Get-ItemProperty $k).Windows
$cur = [regex]::Match($w, 'SharedSection=([\d,]+)').Groups[1].Value
Write-Host "   Current SharedSection=$cur (the third number is the session-0 heap in KB)"
$parts = $cur -split ','
if ($parts.Count -eq 3 -and [int]$parts[2] -lt 4096) {
  if (Ask "   Raise it to $($parts[0]),$($parts[1]),4096?") {
    "$(Get-Date -Format s) SubSystems\Windows before: $w" | Add-Content 'C:\MargoRenders\desktop-heap-backup.txt'
    Set-ItemProperty $k -Name Windows -Value ($w -replace 'SharedSection=[\d,]+', "SharedSection=$($parts[0]),$($parts[1]),4096")
    Write-Host "   Done (old value saved in C:\MargoRenders\desktop-heap-backup.txt). Reboot when no render is running." -ForegroundColor Green
  }
} else { Write-Host "   Already 4096 or more." }
Read-Host "`nPress Enter to close"
