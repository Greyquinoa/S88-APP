# uninstall-cleanup.ps1 - remove services + firewall rule; optionally the data directory.
#
#   uninstall-cleanup.ps1                 services + firewall rule only (data kept)
#   uninstall-cleanup.ps1 -DeleteData     also delete C:\ProgramData\S88x (DB, config, backups)
[CmdletBinding()]
param([switch]$DeleteData)
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  Write-Log '=== Uninstall cleanup ==='
  Stop-ServiceSafe $script:BeService
  Stop-ServiceSafe $script:PgService

  if ((Get-ServiceState $script:BeService) -ne 'Missing') {
    Invoke-Native $script:Nssm @('remove', $script:BeService, 'confirm') -AllowFail | Out-Null
  }
  if ((Get-ServiceState $script:PgService) -ne 'Missing') {
    Invoke-Native (Join-Path $script:PgBin 'pg_ctl.exe') @('unregister', '-N', $script:PgService) -AllowFail | Out-Null
  }
  Invoke-Native netsh @('advfirewall', 'firewall', 'delete', 'rule', "name=$($script:FwRule)") -AllowFail | Out-Null

  if ($DeleteData -and (Test-Path $script:DataDir)) {
    Write-Log "Deleting $($script:DataDir)"
    # Log file lives inside the directory being removed: stop logging to it first
    Remove-Item $script:DataDir -Recurse -Force
  }
  exit 0
}
catch { Write-Host "ERROR: $($_.Exception.Message)"; exit 1 }
