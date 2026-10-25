# backup-db.ps1 - pg_dump the S88x database to backups\<timestamp>-v<appversion>.dump
# and keep only the newest N. Exit code 0 = backup written and verified.
#
#   backup-db.ps1 [-KeepLast 5]
# Used by the installer before every upgrade (an upgrade is aborted if this fails)
# and runnable by hand at any time.
[CmdletBinding()]
param([int]$KeepLast = 5)
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  if (-not (Test-Path $script:EnvFile)) { Write-Log 'No config found - nothing to back up.'; exit 0 }
  Initialize-Dirs
  $cfg = Read-EnvFile
  $port = [int]$cfg['PGPORT']

  if ((Get-ServiceState $script:PgService) -eq 'Missing') { Write-Log 'No S88x database service - nothing to back up.'; exit 0 }
  Start-ServiceSafe $script:PgService 90
  Wait-Postgres $port 60

  $env:PGPASSWORD = $cfg['PGPASSWORD']
  $psql = Join-Path $script:PgBin 'psql.exe'
  $ver = 'unknown'
  try {
    $v = (& $psql -h 127.0.0.1 -p $port -U $cfg['PGUSER'] -d $cfg['PGDATABASE'] -At -c "SELECT value FROM app_meta WHERE key='app_version'" 2>$null)
    if ($v) { $ver = ("$v").Trim() -replace '[^0-9A-Za-z._-]', '' }
  } catch { }

  $file = Join-Path $script:BackupDir ('{0}-v{1}.dump' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $ver)
  Write-Log "Backing up database to $file"
  Invoke-Native (Join-Path $script:PgBin 'pg_dump.exe') @('-h', '127.0.0.1', '-p', "$port", '-U', $cfg['PGUSER'], '-Fc', '-f', $file, $cfg['PGDATABASE']) | Out-Null

  # Verify the archive is readable before trusting it
  Invoke-Native (Join-Path $script:PgBin 'pg_restore.exe') @('-l', $file) | Out-Null
  $size = (Get-Item $file).Length
  if ($size -lt 1024) { throw "Backup suspiciously small ($size bytes)" }
  Write-Log ('Backup OK ({0:N1} MB)' -f ($size / 1MB))

  Get-ChildItem $script:BackupDir -Filter '*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -Skip $KeepLast | ForEach-Object {
    Write-Log "Pruning old backup $($_.Name)"; Remove-Item $_.FullName -Force
  }
  exit 0
}
catch {
  Write-Log "BACKUP FAILED: $($_.Exception.Message)"
  exit 1
}
finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
