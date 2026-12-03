# Run the engine verifier for a movie before accepting bytes into or out of the render outbox.
function Test-MargoMovie([string]$Name) {
  return [IO.Path]::GetExtension($Name) -match '^\.(mp4|m4v|mov|webm|mkv|avi|mxf|mpeg|mpg|m2ts|wmv|ogv|vob|m2v)$'
}
function Assert-MargoMovie([string]$Path) {
  $tool = Join-Path $PSScriptRoot '..\shot\verify-delivery.mjs'
  if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) {
    $config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'nas.json') -Raw | ConvertFrom-Json
    if (-not $config.engine -or -not [IO.Path]::IsPathRooted($config.engine)) { throw 'Install a verified Margo Engine checkout and set engine in nas.json' }
    $tool = Join-Path $config.engine 'tools\shot\verify-delivery.mjs'
  }
  & node $tool $Path
  if ($LASTEXITCODE -ne 0) { throw "Margo refused the production video $Path" }
}
