# make-seed.ps1 - produce installer\seed\seed.dump from the dev database.
#
#   .\make-seed.ps1                         keeps project "PharmaHub" only
#   .\make-seed.ps1 -Keep 'A','B'           keep these projects
#   .\make-seed.ps1 -Keep @()               no projects (global/catalogue data only)
#
# The dev DB is never modified: it is copied to a scratch DB (s88_seed_tmp), sanitised
# there (see seed-sanitize.js), dumped, and the scratch DB is dropped.
# The dump is taken with the same PostgreSQL major version that ships in the installer.
[CmdletBinding()]
param(
  [string[]]$Keep = @('PharmaHub'),
  [string]$PgBin = 'G:\pgSQL\bin'
)
$ErrorActionPreference = 'Stop'
$here    = $PSScriptRoot
$backend = Join-Path (Split-Path $here -Parent) 'backend'
$outDir  = Join-Path $here 'seed'
$scratch = 's88_seed_tmp'

# Dev connection settings come from backend\.env
$cfg = @{}
Get-Content (Join-Path $backend '.env') | Where-Object { $_ -match '^\s*(PG\w+)\s*=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2; $cfg[$k.Trim()] = $v.Trim().Trim('"')
}
foreach ($k in 'PGHOST','PGPORT','PGUSER','PGPASSWORD','PGDATABASE') { if (-not $cfg[$k]) { throw "$k missing from backend\.env" } }
$env:PGPASSWORD = $cfg.PGPASSWORD
$conn = @('-h', $cfg.PGHOST, '-p', $cfg.PGPORT, '-U', $cfg.PGUSER)

function Pg([string]$tool, [string[]]$a) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & (Join-Path $PgBin "$tool.exe") @a 2>&1 | ForEach-Object { "$_" } | Write-Host } finally { $ErrorActionPreference = $prev }
  if ($LASTEXITCODE -ne 0) { throw "$tool failed (exit $LASTEXITCODE)" }
}

New-Item -ItemType Directory -Force $outDir | Out-Null
$full    = Join-Path $env:TEMP 's88x-seed-full.dump'
$seed    = Join-Path $outDir 'seed.dump'

try {
  Write-Host "Dumping dev database $($cfg.PGDATABASE)..."
  Pg 'pg_dump' ($conn + @('-Fc', '--no-owner', '--no-privileges', '-f', $full, $cfg.PGDATABASE))
  Pg 'dropdb'   ($conn + @('--if-exists', $scratch))
  Pg 'createdb' ($conn + @($scratch))
  Write-Host 'Restoring into scratch database...'
  Pg 'pg_restore' ($conn + @('--no-owner', '--no-privileges', '-d', $scratch, $full))

  Write-Host 'Sanitising...'
  $env:PGDATABASE = $scratch
  Push-Location $here
  try {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    & node seed-sanitize.js --keep ($Keep -join ',') 2>&1 | ForEach-Object { "$_" } | Write-Host
    if ($LASTEXITCODE -ne 0) { throw 'seed-sanitize failed' }
  } finally { $ErrorActionPreference = $prev; Pop-Location }

  Write-Host "Writing $seed"
  Pg 'pg_dump' ($conn + @('-Fc', '--no-owner', '--no-privileges', '-f', $seed, $scratch))
} finally {
  $env:PGDATABASE = $cfg.PGDATABASE
  try { Pg 'dropdb' ($conn + @('--if-exists', $scratch)) } catch { Write-Warning "could not drop $scratch" }
  Remove-Item $full -Force -ErrorAction SilentlyContinue
}
"{0:N1} MB  {1}" -f ((Get-Item $seed).Length / 1MB), $seed
