# restore-backup.ps1 - roll the database back to a backup made by backup-db.ps1.
#
#   restore-backup.ps1 -File C:\ProgramData\S88x\backups\20260101-120000-v1.0.0.dump
#   restore-backup.ps1 -Latest
#
# Replaces the CURRENT database content. Run elevated. Stops the backend meanwhile.
# After restoring an older backup, reinstall the matching older app version if the
# newer one changed the schema (the app only migrates forward).
[CmdletBinding()]
param([string]$File = '', [switch]$Latest)
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  if ($Latest) { $File = (Get-ChildItem $script:BackupDir -Filter '*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName }
  if (-not $File -or -not (Test-Path $File)) { throw 'Specify an existing backup with -File <path> (or -Latest).' }
  if (-not (Test-Path $script:PgSecret)) { throw "Superuser secret not found: $($script:PgSecret)" }

  $cfg = Read-EnvFile; $port = [int]$cfg['PGPORT']
  Write-Log "Validating $File"
  Invoke-Native (Join-Path $script:PgBin 'pg_restore.exe') @('-l', $File) | Out-Null

  Stop-ServiceSafe $script:BeService
  Start-ServiceSafe $script:PgService 90
  Wait-Postgres $port 60

  $env:PGPASSWORD = (Get-Content $script:PgSecret -Raw).Trim()
  $psql = Join-Path $script:PgBin 'psql.exe'
  $base = @('-h', '127.0.0.1', '-p', "$port", '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q')
  $db = $cfg['PGDATABASE']

  Write-Log "Recreating database $db"
  $coll = (& $psql @base -At -c "SELECT datcollate FROM pg_database WHERE datname='template1'").Trim()
  $sql = "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$db' AND pid <> pg_backend_pid();`nDROP DATABASE IF EXISTS $db;`nCREATE DATABASE $db OWNER $($cfg['PGUSER']) ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE '$coll' LC_CTYPE '$coll';"
  Invoke-Native $psql ($base + @('-f', '-')) -InputText $sql | Out-Null

  Write-Log 'Restoring...'
  Invoke-Native (Join-Path $script:PgBin 'pg_restore.exe') @('-h', '127.0.0.1', '-p', "$port", '-U', 'postgres', '-d', $db, '--no-owner', "--role=$($cfg['PGUSER'])", '--exit-on-error', $File) | Out-Null

  Start-ServiceSafe $script:BeService 60
  Write-Log 'Restore complete.'
  exit 0
}
catch {
  Write-Log "RESTORE FAILED: $($_.Exception.Message)"
  exit 1
}
finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
