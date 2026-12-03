# Queue a finished file for the NAS: adds a hard link to it in C:\MargoRenders\outbox under the NAS folder it
# belongs in. The scheduled task "Margo copy to NAS" (copy-to-nas.ps1) copies it within 5 minutes, checks it and
# removes the link; the original stays put. Check C:\MargoRenders\copy-to-nas.log for the result.
#   powershell -NoProfile -ExecutionPolicy Bypass -File C:\MargoRenders\tools\send-to-nas.ps1 "C:\MargoRenders\<Film>\x.mp4" "Channel-Films\Content\<Film>\previews"
param(
  [Parameter(Mandatory)][string]$File,
  [Parameter(Mandatory)][string]$NasFolder,   # relative to the NAS root (see copy-to-nas.ps1)
  [string]$Outbox = 'C:\MargoRenders\outbox'
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'film-proof.ps1')
$src = Get-Item -LiteralPath $File
$movie = Test-MargoMovie $src.Name
if ($movie) { Assert-MargoMovie $src.FullName }
$dir = Join-Path $Outbox $NasFolder.Trim('\')
New-Item -ItemType Directory -Path $dir -Force | Out-Null
# Stage the receipt first. A simultaneous copier never has to trust an unaccompanied movie.
if ($movie) {
  $cert = $src.FullName + '.inputs.json'
  Copy-Item -LiteralPath $cert -Destination (Join-Path $dir ($src.Name + '.inputs.json')) -Force
}
$link = Join-Path $dir $src.Name
if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force }
try {
  New-Item -ItemType HardLink -Path $link -Target $src.FullName | Out-Null
} catch {
  Copy-Item -LiteralPath $src.FullName -Destination $link   # different drive: a real copy instead
}
"queued $($src.Name) -> $NasFolder"
