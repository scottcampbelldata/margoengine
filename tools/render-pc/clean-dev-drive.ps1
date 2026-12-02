# Frees the dev PC's drive of the copies the lanes left behind. Shows every folder and its size, then asks before
# deleting each group. Keeps: $env:SystemDrive\Development\Projects\margoengine-runner (the one copy the render runner builds and
# renders from), C:\MargoRenders\tools, C:\MargoRenders\outbox, C:\MargoRenders\Last Train\cache (the new light bakes),
# and anything not on the lists below. Links inside a folder are removed first, so nothing outside it is touched.
$ErrorActionPreference = 'Continue'
function Ask($q) { (Read-Host "$q [y/n]") -match '^[yY]' }
function SizeGB($p) {
  $line = (robocopy $p NULL /L /S /NJH /BYTES /NFL /NDL /XJ /R:0 /W:0 | Select-String 'Bytes :').Line
  if ($line -match 'Bytes :\s+(\d+)') { [math]::Round([double]$Matches[1] / 1GB, 1) } else { 0 }
}
function Remove-Folder($p) {
  # Unlink junctions and symlinks first (rmdir on a link removes only the link), then delete the folder.
  cmd /c "dir /AL /S /B `"$p`"" 2>$null | Sort-Object Length -Descending | ForEach-Object { cmd /c rmdir "`"$_`"" 2>$null }
  cmd /c rmdir /s /q "`"$p`""
  if (Test-Path $p) { Write-Host "   could not fully remove $p" -ForegroundColor Yellow } else { Write-Host "   removed $p" -ForegroundColor Green }
}
$drive = Get-PSDrive C
Write-Host ("C: free before: {0:N1} GB of {1:N1} GB" -f ($drive.Free / 1GB), (($drive.Used + $drive.Free) / 1GB)) -ForegroundColor Cyan

$groups = [ordered]@{
  'Lane copies of the engine (the runner keeps its own)' = @(Get-ChildItem $env:SystemDrive\Development\Projects -Directory -Filter 'margoengine-*' -EA SilentlyContinue | Where-Object Name -ne 'margoengine-runner' | ForEach-Object FullName) + @('C:\TrainLane') + @(Get-ChildItem $env:PUBLIC -Directory -Filter 'trainlane*' -EA SilentlyContinue | ForEach-Object FullName)
  'Lane scratch render folders' = @(Get-ChildItem C:\MargoRenders -Directory -EA SilentlyContinue | Where-Object { $_.Name -notin 'tools', 'outbox', 'Last Train', 'shots' } | ForEach-Object FullName)
  'Last Train old footage and frames (every draft so far predates the fixes; draft 01 is safe on the NAS)' = @('C:\MargoRenders\Last Train\footage', 'C:\MargoRenders\Last Train\frames') + @(Get-ChildItem 'C:\MargoRenders\Last Train' -Directory -Filter 'frames-*' -EA SilentlyContinue | ForEach-Object FullName) + @(Get-ChildItem 'C:\MargoRenders\Last Train' -File -Filter '*.mp4' -EA SilentlyContinue | ForEach-Object FullName)
}
foreach ($name in $groups.Keys) {
  $items = @($groups[$name] | Where-Object { $_ -and (Test-Path $_) })
  if (-not $items) { continue }
  Write-Host "`n$name" -ForegroundColor Cyan
  $total = 0
  foreach ($p in $items) { $g = if ((Get-Item $p).PSIsContainer) { SizeGB $p } else { [math]::Round((Get-Item $p).Length / 1GB, 1) }; $total += $g; Write-Host ("   {0,7:N1} GB  {1}" -f $g, $p) }
  if (Ask ("   Delete these {0} ({1:N1} GB)? This cannot be undone" -f $items.Count, $total)) {
    foreach ($p in $items) { if ((Get-Item $p).PSIsContainer) { Remove-Folder $p } else { Remove-Item -LiteralPath $p -Force; Write-Host "   removed $p" -ForegroundColor Green } }
  }
}
$other = '$env:SystemDrive\Development\Projects\margoengine'
if (Test-Path $other) { Write-Host "`nNot touched: $other (not made by the lanes; delete it yourself if it is yours and unused)." -ForegroundColor DarkGray }
$drive = Get-PSDrive C
Write-Host ("`nC: free after: {0:N1} GB" -f ($drive.Free / 1GB)) -ForegroundColor Cyan
Read-Host 'Press Enter to close'
