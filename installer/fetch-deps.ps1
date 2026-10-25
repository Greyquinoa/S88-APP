# fetch-deps.ps1 - stage third-party binaries into installer\vendor\ (gitignored).
#   vendor\pgsql\   PostgreSQL 18 Windows binaries (bin, lib, share only)
#   vendor\nssm.exe NSSM service wrapper (64-bit)
#
# PostgreSQL: by default copied from a local EDB install (so the bundled major.minor
# matches the dev DB the seed is dumped from). Pass -PgSource to point elsewhere, or
# -PgZipUrl to download the EDB "binaries zip" instead. Major version MUST match
# what the seed.dump was created with, and can never change in an upgrade
# (see installer\README.md).
[CmdletBinding()]
param(
  [string]$PgSource = 'G:\pgSQL',
  [string]$PgZipUrl = '',
  [string]$PgZipSha256 = '',
  [string]$NssmUrl = 'https://nssm.cc/release/nssm-2.24.zip',
  # Pin after first download: the script prints the actual hash when none is given.
  [string]$NssmSha256 = ''
)
$ErrorActionPreference = 'Stop'
$vendor = Join-Path $PSScriptRoot 'vendor'
New-Item -ItemType Directory -Force $vendor | Out-Null

function Get-Verified([string]$Url, [string]$Sha, [string]$Out) {
  Write-Host "Downloading $Url"
  Invoke-WebRequest -Uri $Url -OutFile $Out -UseBasicParsing
  if ($Sha) {
    $h = (Get-FileHash $Out -Algorithm SHA256).Hash.ToLower()
    if ($h -ne $Sha.ToLower()) { throw "SHA256 mismatch for $Url`n expected $Sha`n actual   $h" }
  } else { Write-Warning "No SHA256 supplied for $Url - actual: $((Get-FileHash $Out -Algorithm SHA256).Hash)" }
}

# -- PostgreSQL ----------------------------------------------------------------
$pg = Join-Path $vendor 'pgsql'
if (-not (Test-Path (Join-Path $pg 'bin\postgres.exe'))) {
  $tmp = Join-Path $env:TEMP "s88x-pg-$(Get-Random)"
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    if ($PgZipUrl) {
      Get-Verified $PgZipUrl $PgZipSha256 (Join-Path $tmp 'pg.zip')
      Expand-Archive (Join-Path $tmp 'pg.zip') -DestinationPath $tmp
      $PgSource = (Get-ChildItem $tmp -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'bin\postgres.exe') } | Select-Object -First 1).FullName
    }
    if (-not $PgSource -or -not (Test-Path (Join-Path $PgSource 'bin\postgres.exe'))) {
      throw "PostgreSQL binaries not found. Install PG 18 locally or pass -PgSource / -PgZipUrl."
    }
    Write-Host "Staging PostgreSQL from $PgSource"
    New-Item -ItemType Directory $pg | Out-Null
    foreach ($d in 'bin','lib','share') {
      Copy-Item (Join-Path $PgSource $d) (Join-Path $pg $d) -Recurse
    }
    # Trim what a bundled server never needs
    Get-ChildItem (Join-Path $pg 'bin') -Include 'pgAdmin*','stackbuilder*','pg_regress*' -Recurse -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
    Get-ChildItem (Join-Path $pg 'bin') -File | Where-Object { $_.Name -match '^(ecpg|pg_test_|pgbench|clusterdb|reindexdb|vacuumdb|oid2name|vacuumlo|pg_archivecleanup|pg_waldump)' } | Remove-Item -Force
  } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
& (Join-Path $pg 'bin\postgres.exe') --version

# -- NSSM ----------------------------------------------------------------------
$nssm = Join-Path $vendor 'nssm.exe'
if (-not (Test-Path $nssm)) {
  $tmp = Join-Path $env:TEMP "s88x-nssm-$(Get-Random)"
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    # Preferred: winget's NSSM 2.24-101 (manifest-hash verified; fixes 2.24 issues on Win10+).
    # `winget download` only fetches the package, nothing is installed. Falls back to nssm.cc.
    $zip = Join-Path $tmp 'nssm.zip'
    $got = $false
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      $wd = Join-Path $tmp 'winget'
      & winget download --id NSSM.NSSM --exact --download-directory $wd --accept-package-agreements --accept-source-agreements 2>&1 | Out-Host
      $dl = Get-ChildItem $wd -Filter *.zip -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($dl) { Copy-Item $dl.FullName $zip; $got = $true; Write-Host "NSSM from winget: $($dl.Name)" }
    }
    if (-not $got) { Get-Verified $NssmUrl $NssmSha256 $zip }
    Expand-Archive $zip -DestinationPath $tmp
    Copy-Item (Get-ChildItem $tmp -Recurse -Filter nssm.exe | Where-Object { $_.FullName -match 'win64' } | Select-Object -First 1).FullName $nssm
  } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
Write-Host "NSSM: $nssm"
Write-Host 'fetch-deps done.'
