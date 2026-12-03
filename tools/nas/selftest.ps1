# Self-test for send-to-nas.ps1 and copy-to-nas.ps1 against two local folders (no NAS needed).
# Exits non-zero when a step fails. Run: powershell -NoProfile -ExecutionPolicy Bypass -File tools\nas\selftest.ps1
$ErrorActionPreference = 'Stop'
$t = Join-Path ([IO.Path]::GetTempPath()) ("margo-nas-selftest-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory "$t\src", "$t\nas" -Force | Out-Null
$fail = @()
$mx = 'Global\MargoCopyToNasSelftest-' + [guid]::NewGuid().ToString('N')   # never blocked by the live task
try {
  Set-Content "$t\src\small.txt" 'small'
  [IO.File]::WriteAllBytes("$t\src\big.bin", (New-Object byte[] (2MB)))
  & "$PSScriptRoot\send-to-nas.ps1" "$t\src\big.bin" 'Films\Test' -Outbox "$t\outbox" | Out-Null
  & "$PSScriptRoot\send-to-nas.ps1" "$t\src\small.txt" 'Films\Test' -Outbox "$t\outbox" | Out-Null
  & {
    function Get-FileHash { throw 'The launcher did not load the Get-FileHash command' }
    & "$PSScriptRoot\copy-to-nas.ps1" -Outbox "$t\outbox" -DestRoot "$t\nas" -Log "$t\log.txt" -MutexName $mx
  }

  foreach ($n in 'small.txt', 'big.bin') {
    if (-not (Test-Path "$t\nas\Films\Test\$n")) { $fail += "$n did not reach the NAS stand-in" ; continue }
    $expected = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$t\src\$n"))
    $actual = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$t\nas\Films\Test\$n"))
    if ($expected -cne $actual) { $fail += "$n differs on the NAS stand-in" }
    if (-not (Test-Path "$t\src\$n")) { $fail += "$n original was removed" }
  }
  if (Get-ChildItem "$t\outbox" -Recurse -Force) { $fail += 'outbox is not empty after the copy' }
  $log = @(Get-Content "$t\log.txt")
  if ($log.Count -ne 2 -or ($log | Where-Object { $_ -notmatch ' OK ' })) { $fail += "log should have two OK lines: $($log -join ' | ')" }
  elseif ($log[0] -notmatch 'small\.txt') { $fail += 'the smaller file was not copied first' }

  # A file that cannot reach the NAS stays queued and is logged as an error.
  & "$PSScriptRoot\send-to-nas.ps1" "$t\src\small.txt" 'Films\Test' -Outbox "$t\outbox" | Out-Null
  & "$PSScriptRoot\copy-to-nas.ps1" -Outbox "$t\outbox" -DestRoot "$t\no-such-nas" -Log "$t\log.txt" -MutexName $mx
  if (-not (Test-Path "$t\outbox\Films\Test\small.txt")) { $fail += 'a file that could not be copied left the outbox' }
  if (-not ((Get-Content "$t\log.txt" -Tail 1) -match 'ERROR')) { $fail += 'an unreachable NAS was not logged as an error' }
} finally {
  $testRoot = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName.TrimEnd('\')
  $fixture = (Get-Item -LiteralPath $t)
  if ($fixture.Parent.FullName.TrimEnd('\') -ne $testRoot -or
      ($fixture.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-ChildItem -LiteralPath $fixture.FullName -Recurse -Force -Attributes ReparsePoint)) {
    throw "Refusing to remove an unsafe NAS fixture path: $t"
  }
  Remove-Item -LiteralPath $fixture.FullName -Recurse -Force
}
if ($fail) { $fail | ForEach-Object { Write-Host "FAIL $_" -ForegroundColor Red }; exit 1 }
Write-Host 'selftest: all checks passed' -ForegroundColor Green
