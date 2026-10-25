# launch-app.ps1 - open S88x in a chrome-less browser window.
# Waits (up to 60 s) for the backend after a fresh boot, then tries Chrome, then Edge
# in --app mode, and finally falls back to the default browser.
$ErrorActionPreference = 'SilentlyContinue'
$envFile = Join-Path $env:ProgramData 'S88x\config\.env'
$port = 3001
if (Test-Path $envFile) {
  $m = Select-String -Path $envFile -Pattern '^\s*PORT\s*=\s*(\d+)' | Select-Object -First 1
  if ($m) { $port = [int]$m.Matches[0].Groups[1].Value }
}
$url = "http://localhost:$port"

# Wait for the services (they auto-start at boot, but may still be coming up)
$ready = $false
for ($i = 0; $i -lt 60 -and -not $ready; $i++) {
  try { $ready = (Invoke-WebRequest "$url/api/healthz" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { Start-Sleep -Seconds 1 }
}
if (-not $ready) {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show("S88x is not responding on port $port.`nCheck that the 'S88x Backend' and 'S88x PostgreSQL' services are running.`nLogs: $env:ProgramData\S88x\logs", 'S88x', 'OK', 'Warning')
  exit 1
}

$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$browser = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($browser) { Start-Process $browser -ArgumentList "--app=$url", '--new-window' }
else { Start-Process $url }
