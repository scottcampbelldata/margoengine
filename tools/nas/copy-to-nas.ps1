# Margo copy to NAS (runs as Scott's account from the scheduled task "Margo copy to NAS", every 5 minutes).
# Every file under the outbox is copied to the same relative path on the NAS, checked by size and SHA-256,
# and then removed from the outbox. Lanes put files in with send-to-nas.ps1, which adds a hard link, so the
# original render stays where it is on C: and the outbox costs no extra disk space.
#   C:\MargoRenders\outbox\Channel-Films\Content\<Film>\previews\x.mp4
#     -> <NAS root>\Channel-Films\Content\<Film>\previews\x.mp4
# The NAS root comes from -DestRoot, else MARGO_NAS_ROOT, else nas.json beside this script: { "root": "\\\\server\\share" }.
param(
  [string]$Outbox = 'C:\MargoRenders\outbox',
  [string]$DestRoot = $env:MARGO_NAS_ROOT,
  [string]$Log = 'C:\MargoRenders\copy-to-nas.log',
  [string]$MutexName = 'Global\MargoCopyToNas'   # one run at a time; selftest.ps1 passes its own
)
$ErrorActionPreference = 'Stop'
if (-not $DestRoot -and (Test-Path "$PSScriptRoot\nas.json")) { $DestRoot = (Get-Content "$PSScriptRoot\nas.json" -Raw | ConvertFrom-Json).root }
if (-not $DestRoot) { throw 'No NAS root: pass -DestRoot, set MARGO_NAS_ROOT or write nas.json beside copy-to-nas.ps1' }

. (Join-Path $PSScriptRoot 'film-proof.ps1')
function Write-Log([string]$msg) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $Log -Value $line
}

function Get-MargoFileSha256([string]$Path) {
  # Scheduled and render-runner processes can inherit another PowerShell edition's module path.
  $hash = [Security.Cryptography.SHA256]::Create()
  try {
    $stream = [IO.File]::OpenRead($Path)
    try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose() }
  } finally {
    $hash.Dispose()
  }
}

# One run at a time.
$mutex = New-Object System.Threading.Mutex($false, $MutexName)
if (-not $mutex.WaitOne(0)) { exit 0 }
try {
  if (-not (Test-Path $Outbox)) { New-Item -ItemType Directory -Path $Outbox | Out-Null }
  $files = @(Get-ChildItem -Path $Outbox -Recurse -File | Where-Object { $_.Name -notmatch '\.partial\.|^\.' } | Sort-Object Length)  # small files first, so a phone copy never waits behind a master
  if ($files.Count -eq 0) { exit 0 }

  if (-not (Test-Path $DestRoot)) {
    Write-Log "ERROR cannot reach $DestRoot as $(whoami); is the NAS login saved for this account? $($files.Count) file(s) waiting"
    exit 1
  }

  $movieFailed = $false
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($Outbox.Length).TrimStart('\')
    $dest = Join-Path $DestRoot $rel
    # A movie copies its authenticated receipt with it. A loose sidecar is never promoted.
    if ($f.Name.EndsWith('.inputs.json') -and (Test-MargoMovie ($f.Name.Substring(0,$f.Name.Length-12)))) { continue }
    $movie = $false
    $locked = $null
    $receiptLock = $null
    # Skip a file something is still writing.
    try { $h = [IO.File]::Open($f.FullName, 'Open', 'Read', 'Read'); $h.Close() } catch { continue }
    try {
      $movie=Test-MargoMovie $f.Name
      if ($movie) {
        $locked=[IO.File]::Open($f.FullName,'Open','Read','Read')
        $receiptLock=[IO.File]::Open(($f.FullName+'.inputs.json'),'Open','Read','Read')
        Assert-MargoMovie $f.FullName
      }
      $destDir = Split-Path $dest -Parent
      if (-not (Test-Path $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
      $start = Get-Date
      $null = robocopy (Split-Path $f.FullName -Parent) $destDir $f.Name /Z /J /R:2 /W:10 /NP /NJH /NJS /NFL /NDL
      if ($LASTEXITCODE -ge 8) { throw "robocopy exit $LASTEXITCODE" }
      $d = Get-Item -LiteralPath $dest
      if ($d.Length -ne $f.Length) { throw "size differs: $($f.Length) here, $($d.Length) on the NAS" }
      $a = Get-MargoFileSha256 $f.FullName
      $b = Get-MargoFileSha256 $dest
      if ($a -ne $b) { throw "SHA-256 differs: $a here, $b on the NAS" }
      if ($movie) {
        Copy-Item -LiteralPath ($f.FullName+'.inputs.json') -Destination ($dest+'.inputs.json') -Force
        if ((Get-MargoFileSha256 ($dest+'.inputs.json')) -ne (Get-MargoFileSha256 ($f.FullName+'.inputs.json'))) { throw 'NAS movie receipt differs' }
        $receiptLock.Dispose()
        $locked.Dispose()
        Remove-Item -LiteralPath ($f.FullName+'.inputs.json') -Force
      }
      Remove-Item -LiteralPath $f.FullName -Force
      $secs = [math]::Max(1, ((Get-Date) - $start).TotalSeconds)
      Write-Log ("OK {0} ({1:N1} MB, {2:N0} s, SHA-256 {3})" -f $rel, ($f.Length / 1MB), $secs, $a)
    } catch {
      if ($movie) { $movieFailed = $true }
      Write-Log "ERROR $rel : $($_.Exception.Message) (left in the outbox; next run tries again)"
    } finally {
      if ($null -ne $receiptLock) { $receiptLock.Dispose() }
      if ($null -ne $locked) { $locked.Dispose() }
    }
  }

  # Tidy empty folders left in the outbox.
  Get-ChildItem -Path $Outbox -Recurse -Directory | Sort-Object { $_.FullName.Length } -Descending |
    Where-Object { -not (Get-ChildItem -LiteralPath $_.FullName -Force) } | Remove-Item -Force
  if ($movieFailed) { exit 1 }
} finally {
  $mutex.ReleaseMutex()
}
