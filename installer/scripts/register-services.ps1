# register-services.ps1 - create/refresh the two Windows services and start them.
# Idempotent: safe on fresh install, upgrade and re-install.
#
#   S88xPostgres  pg_ctl-registered service, runs as NT AUTHORITY\NetworkService
#                 (PostgreSQL refuses to run as an administrator; LocalSystem is one)
#   S88xBackend   NSSM-wrapped s88x-backend.exe, runs as NT AUTHORITY\LocalService,
#                 depends on S88xPostgres
#
#   register-services.ps1 [-OpenFirewall] [-NoStart]
[CmdletBinding()]
param([switch]$OpenFirewall, [switch]$NoStart)
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  Write-Log '=== Registering services ==='
  foreach ($f in $script:Nssm, $script:BackendExe, (Join-Path $script:PgBin 'pg_ctl.exe')) {
    if (-not (Test-Path $f)) { throw "Missing installed file: $f" }
  }
  if (-not (Test-Path $script:Marker)) { throw 'Database is not initialised (run init-db.ps1 first).' }
  $cfg = Read-EnvFile
  $port = [int]$cfg['PORT']; $pgPort = [int]$cfg['PGPORT']
  Set-DataAcl

  # -- PostgreSQL ---------------------------------------------------------------
  $pgctl = Join-Path $script:PgBin 'pg_ctl.exe'
  Stop-ServiceSafe $script:BeService
  Stop-ServiceSafe $script:PgService
  if ((Get-ServiceState $script:PgService) -ne 'Missing') {
    Invoke-Native $pgctl @('unregister', '-N', $script:PgService) -AllowFail | Out-Null   # re-register: picks up a moved install dir
  }
  Write-Log "Registering $($script:PgService)"
  Invoke-Native $pgctl @('register', '-N', $script:PgService, '-U', 'NT AUTHORITY\NetworkService', '-D', $script:PgData, '-S', 'auto') | Out-Null
  Invoke-Native sc.exe @('description', $script:PgService, 'S88x PostgreSQL database (localhost only)') -AllowFail | Out-Null

  # -- Backend (NSSM) -----------------------------------------------------------
  $n = $script:Nssm
  if ((Get-ServiceState $script:BeService) -eq 'Missing') {
    Write-Log "Registering $($script:BeService)"
    Invoke-Native $n @('install', $script:BeService, $script:BackendExe) | Out-Null
  }
  $beDir = Split-Path $script:BackendExe -Parent
  $settings = @(
    @('Application', $script:BackendExe),
    @('AppDirectory', $beDir),
    @('AppEnvironmentExtra', "S88X_CONFIG=$($script:EnvFile)"),
    @('DisplayName', 'S88x Backend'),
    @('Description', 'S88x application server (API + web UI)'),
    @('Start', 'SERVICE_AUTO_START'),
    @('DependOnService', $script:PgService),
    @('ObjectName', 'NT AUTHORITY\LocalService', ''),
    @('AppStdout', (Join-Path $script:LogDir 'backend.log')),
    @('AppStderr', (Join-Path $script:LogDir 'backend.log')),
    @('AppRotateFiles', '1'), @('AppRotateOnline', '1'), @('AppRotateBytes', '10485760'),
    @('AppExit', 'Default', 'Restart'),
    @('AppRestartDelay', '5000')
  )
  foreach ($s in $settings) { Invoke-Native $n (@('set', $script:BeService) + $s) | Out-Null }

  # -- Firewall (LAN access to the web UI only; PostgreSQL stays localhost-bound) ---
  Invoke-Native netsh @('advfirewall', 'firewall', 'delete', 'rule', "name=$($script:FwRule)") -AllowFail | Out-Null
  if ($OpenFirewall) {
    Write-Log "Opening inbound TCP $port (domain + private networks)"
    Invoke-Native netsh @('advfirewall', 'firewall', 'add', 'rule', "name=$($script:FwRule)", 'dir=in', 'action=allow', 'protocol=TCP', "localport=$port", 'profile=domain,private') | Out-Null
  }

  if (-not $NoStart) {
    Start-ServiceSafe $script:PgService 90
    Wait-Postgres $pgPort 60
    Start-ServiceSafe $script:BeService 60
    Write-Log "Waiting for http://127.0.0.1:$port/api/healthz"
    if (-not (Wait-Url "http://127.0.0.1:$port/api/healthz" 90)) {
      throw "Backend did not become healthy - see $($script:LogDir)\backend.log"
    }
    Write-Log 'Services running.'
  }
  exit 0
}
catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  exit 1
}
