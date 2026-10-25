# set-ports.ps1 - change the backend and/or PostgreSQL port after installation.
#
#   set-ports.ps1 -BackendPort 3010
#   set-ports.ps1 -PgPort 5440
#   set-ports.ps1 -BackendPort 3010 -PgPort 5440
#
# Updates config\.env, postgresql.conf and the firewall rule, then restarts both
# services. Run elevated (the Start-menu shortcut does).
[CmdletBinding()]
param([int]$BackendPort = 0, [int]$PgPort = 0, [switch]$Prompt)
. (Join-Path $PSScriptRoot 'common.ps1')

# -Prompt (Start-menu shortcut): elevate, then ask for the new ports
if ($Prompt) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Prompt"
    exit 0
  }
  $c = Read-EnvFile
  $a = Read-Host "Web application port [$($c['PORT'])]"
  $b = Read-Host "Database port [$($c['PGPORT'])]"
  if ($a) { $BackendPort = [int]$a }
  if ($b) { $PgPort = [int]$b }
}

try {
  if (-not (Test-Path $script:EnvFile)) { throw 'S88x is not configured on this machine.' }
  $cfg = Read-EnvFile
  $curBe = [int]$cfg['PORT']; $curPg = [int]$cfg['PGPORT']
  if ($BackendPort -eq 0) { $BackendPort = $curBe }
  if ($PgPort -eq 0) { $PgPort = $curPg }
  foreach ($p in $BackendPort, $PgPort) { if ($p -lt 1024 -or $p -gt 65535) { throw "Invalid port $p (use 1024-65535)." } }
  if ($BackendPort -eq $PgPort) { throw 'Backend and PostgreSQL ports must differ.' }

  Stop-ServiceSafe $script:BeService
  Stop-ServiceSafe $script:PgService
  # Only ports that actually change must be free (the services are stopped now)
  if ($BackendPort -ne $curBe -and -not (Test-PortFree $BackendPort)) { throw "Port $BackendPort is already in use." }
  if ($PgPort -ne $curPg -and -not (Test-PortFree $PgPort)) { throw "Port $PgPort is already in use." }

  Write-Log "Ports: backend $curBe -> $BackendPort, PostgreSQL $curPg -> $PgPort"
  Set-EnvValue 'PORT' "$BackendPort"
  Set-EnvValue 'PGPORT' "$PgPort"

  $conf = Join-Path $script:PgData 'postgresql.conf'
  $text = Get-Content $conf
  # The installer appended a single 'port = N' line under the S88x marker; replace the last one
  $idx = ($text | Select-String -Pattern '^\s*port\s*=' | Select-Object -Last 1).LineNumber
  if (-not $idx) { throw 'port setting not found in postgresql.conf' }
  $text[$idx - 1] = "port = $PgPort"
  Set-Content -Path $conf -Value $text -Encoding ASCII

  $rule = & netsh advfirewall firewall show rule name="$($script:FwRule)" 2>$null
  if ($LASTEXITCODE -eq 0) {
    Invoke-Native netsh @('advfirewall', 'firewall', 'delete', 'rule', "name=$($script:FwRule)") -AllowFail | Out-Null
    Invoke-Native netsh @('advfirewall', 'firewall', 'add', 'rule', "name=$($script:FwRule)", 'dir=in', 'action=allow', 'protocol=TCP', "localport=$BackendPort", 'profile=domain,private') | Out-Null
  }

  Start-ServiceSafe $script:PgService 90
  Wait-Postgres $PgPort 60
  Start-ServiceSafe $script:BeService 60
  if (-not (Wait-Url "http://127.0.0.1:$BackendPort/api/healthz" 90)) { throw 'Backend did not become healthy on the new port.' }
  Write-Log "Done. Open http://localhost:$BackendPort"
  if ($Prompt) { Read-Host 'Press Enter to close' | Out-Null }
  exit 0
}
catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  if ($Prompt) { Read-Host 'Press Enter to close' | Out-Null }
  exit 1
}
