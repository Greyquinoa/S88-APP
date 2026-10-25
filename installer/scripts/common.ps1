# common.ps1 - shared helpers for the S88x install-time scripts (dot-source me).
# Keep this file ASCII-only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
$ErrorActionPreference = 'Stop'

$script:AppName     = 'S88x'
$script:PgService   = 'S88xPostgres'
$script:BeService   = 'S88xBackend'
$script:FwRule      = 'S88x Backend'
$script:InstallDir  = Split-Path $PSScriptRoot -Parent            # ...\S88x  (scripts\ sits directly under it)
$script:DataDir     = if ($env:S88X_DATADIR) { $env:S88X_DATADIR } else { Join-Path $env:ProgramData 'S88x' }   # override: testing only
$script:PgData      = Join-Path $script:DataDir 'pgdata'
$script:ConfigDir   = Join-Path $script:DataDir 'config'
$script:SecureDir   = Join-Path $script:DataDir 'secure'
$script:LogDir      = Join-Path $script:DataDir 'logs'
$script:BackupDir   = Join-Path $script:DataDir 'backups'
$script:EnvFile     = Join-Path $script:ConfigDir '.env'
$script:PgSecret    = Join-Path $script:SecureDir 'pg-superuser.secret'
$script:Marker      = Join-Path $script:PgData '.restored'
$script:PgBin       = Join-Path $script:InstallDir 'pgsql\bin'
$script:BackendExe  = Join-Path $script:InstallDir 'backend\s88x-backend.exe'
$script:Nssm        = Join-Path $script:InstallDir 'nssm.exe'
$script:SeedDump    = Join-Path $script:InstallDir 'db\seed.dump'

# Well-known SIDs (locale independent)
$script:SidSystem = '*S-1-5-18'; $script:SidAdmins = '*S-1-5-32-544'
$script:SidLocalService = '*S-1-5-19'; $script:SidNetworkService = '*S-1-5-20'

function Initialize-Dirs {
  foreach ($d in $script:DataDir, $script:ConfigDir, $script:SecureDir, $script:LogDir, $script:BackupDir) {
    New-Item -ItemType Directory -Force $d | Out-Null
  }
}

function Write-Log([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Write-Host $line
  try {
    New-Item -ItemType Directory -Force $script:LogDir | Out-Null
    Add-Content -Path (Join-Path $script:LogDir 'install.log') -Value $line -Encoding ASCII
  } catch { }
}

# Run a native tool; success is judged by exit code only (PS 5.1 turns stderr output of
# native commands into errors under 'Stop'). Arguments are never logged (may hold secrets).
function Invoke-Native {
  param([string]$Exe, [string[]]$Arguments = @(), [string]$InputText = $null, [switch]$AllowFail)
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try {
    if ($null -ne $InputText) { $out = $InputText | & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } }
    else { $out = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" } }
  } finally { $ErrorActionPreference = $prev }
  $code = $LASTEXITCODE
  foreach ($l in @($out)) { if ($l) { Write-Log "  $l" } }
  if ($code -ne 0 -and -not $AllowFail) { throw ('{0} failed (exit {1})' -f [IO.Path]::GetFileName($Exe), $code) }
  return $code
}

# For tools that leave a background child behind (pg_ctl start -> postgres.exe): the child
# inherits stdout, so a pipe-based Invoke-Native would never see end-of-output and hang.
# Start without redirection and wait on the process handle only. Output goes to the -l log.
function Invoke-Detached {
  param([string]$Exe, [string[]]$Arguments = @(), [int]$TimeoutSec = 120)
  $argLine = ($Arguments | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
  $p = Start-Process -FilePath $Exe -ArgumentList $argLine -PassThru -WindowStyle Hidden
  if (-not $p.WaitForExit($TimeoutSec * 1000)) { try { $p.Kill() } catch { }; throw ('{0} timed out after {1} s' -f [IO.Path]::GetFileName($Exe), $TimeoutSec) }
  if ($p.ExitCode -ne 0) { throw ('{0} failed (exit {1})' -f [IO.Path]::GetFileName($Exe), $p.ExitCode) }
}

function New-Secret([int]$Length = 32) {
  $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  $bytes = New-Object byte[] $Length
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  $rng.GetBytes($bytes); $rng.Dispose()
  -join ($bytes | ForEach-Object { $alphabet[$_ % $alphabet.Length] })
}

function Read-EnvFile([string]$Path = $script:EnvFile) {
  $h = @{}
  if (Test-Path $Path) {
    foreach ($l in Get-Content $Path) {
      if ($l -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') { $h[$Matches[1]] = $Matches[2].Trim('"') }
    }
  }
  return $h
}

function Set-EnvValue([string]$Key, [string]$Value, [string]$Path = $script:EnvFile) {
  $lines = @(); if (Test-Path $Path) { $lines = @(Get-Content $Path) }
  $found = $false
  $lines = $lines | ForEach-Object { if ($_ -match "^\s*$Key\s*=") { $found = $true; "$Key=$Value" } else { $_ } }
  if (-not $found) { $lines = @($lines) + "$Key=$Value" }
  Set-Content -Path $Path -Value $lines -Encoding ASCII
}

function Set-DataAcl {
  Initialize-Dirs
  if ($env:S88X_DATADIR) { Write-Log 'S88X_DATADIR override set - skipping ACL changes (testing only)'; return }
  # config: admins/SYSTEM full, backend service account (LocalService) read-only
  Invoke-Native icacls @($script:ConfigDir, '/inheritance:r', '/grant:r', "$($script:SidSystem):(OI)(CI)F", "$($script:SidAdmins):(OI)(CI)F", "$($script:SidLocalService):(OI)(CI)RX") | Out-Null
  # secure + backups: admins/SYSTEM only
  foreach ($d in $script:SecureDir, $script:BackupDir) {
    Invoke-Native icacls @($d, '/inheritance:r', '/grant:r', "$($script:SidSystem):(OI)(CI)F", "$($script:SidAdmins):(OI)(CI)F") | Out-Null
  }
  # logs: backend service account may write
  Invoke-Native icacls @($script:LogDir, '/grant', "$($script:SidLocalService):(OI)(CI)M") | Out-Null
}

function Test-PortFree([int]$Port) {
  $c = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
  return -not $c
}

function Wait-Url([string]$Url, [int]$TimeoutSec = 60) {
  $end = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $end) {
    try { $r = Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { return $true } } catch { }
    Start-Sleep -Milliseconds 1000
  }
  return $false
}

function Get-ServiceState([string]$Name) {
  $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
  if ($s) { return [string]$s.Status } else { return 'Missing' }
}

function Stop-ServiceSafe([string]$Name, [int]$TimeoutSec = 60) {
  $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
  if ($s -and $s.Status -ne 'Stopped') {
    Write-Log "Stopping $Name"
    Stop-Service -Name $Name -Force -ErrorAction SilentlyContinue
    try { $s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds($TimeoutSec)) } catch { throw "$Name did not stop within $TimeoutSec s" }
  }
}

function Start-ServiceSafe([string]$Name, [int]$TimeoutSec = 60) {
  $s = Get-Service -Name $Name -ErrorAction Stop
  if ($s.Status -ne 'Running') {
    Write-Log "Starting $Name"
    Start-Service -Name $Name
    try { $s.WaitForStatus('Running', [TimeSpan]::FromSeconds($TimeoutSec)) } catch { throw "$Name did not start within $TimeoutSec s" }
  }
}

# Wait until Postgres accepts connections on the configured port.
function Wait-Postgres([int]$Port, [int]$TimeoutSec = 60) {
  $end = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $end) {
    $code = Invoke-Native (Join-Path $script:PgBin 'pg_isready.exe') @('-h', '127.0.0.1', '-p', "$Port") -AllowFail
    if ($code -eq 0) { return }
    Start-Sleep -Milliseconds 1000
  }
  throw "PostgreSQL did not accept connections on port $Port within $TimeoutSec s"
}
