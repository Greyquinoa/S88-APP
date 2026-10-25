# build.ps1 - build everything and produce dist\S88x-Setup-<ver>.exe
#
#   .\build.ps1                 full build (frontend, backend exe, smoke test, installer)
#   .\build.ps1 -SkipFrontend   reuse frontend\dist
#   .\build.ps1 -NoInstaller    stop after the staged app + smoke test (no Inno Setup needed)
#   .\build.ps1 -SeedDump path  use an explicit seed.dump (default: installer\seed\seed.dump)
#
# Requires: Node 24+ (its node.exe becomes the SEA runtime), and for the installer
# step Inno Setup 6 + vendor\ (run fetch-deps.ps1) + seed\seed.dump (run make-seed.ps1).
[CmdletBinding()]
param(
  [switch]$SkipFrontend,
  [switch]$NoInstaller,
  [switch]$SkipSmokeTest,
  [string]$SeedDump = ''
)
$ErrorActionPreference = 'Stop'
$here    = $PSScriptRoot
$repo    = Split-Path $here -Parent
$backend = Join-Path $repo 'backend'
$front   = Join-Path $repo 'frontend'
$stage   = Join-Path $here 'build\stage'      # intermediate files
$app     = Join-Path $here 'build\app'        # exactly what is installed under {app}
$version = (Get-Content (Join-Path $backend 'package.json') -Raw | ConvertFrom-Json).version

function Step($m) { Write-Host "`n=== $m" -ForegroundColor Cyan }
function Run($exe, [string[]]$a) {
  # Native tools (node, npm, esbuild) write progress to stderr; PS 5.1 would turn that
  # into a terminating error under 'Stop', so judge success by exit code only.
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $exe @a 2>&1 | ForEach-Object { "$_" } | Write-Host } finally { $ErrorActionPreference = $prev }
  if ($LASTEXITCODE -ne 0) { throw "$exe $($a -join ' ') failed (exit $LASTEXITCODE)" }
}

Step "S88x $version - clean"
Remove-Item (Join-Path $here 'build') -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $stage, "$app\backend\assets", "$app\backend\node_modules" | Out-Null

# -- 1. Frontend ---------------------------------------------------------------
if (-not $SkipFrontend) {
  Step 'Frontend build'
  Push-Location $front
  try { Run npm @('ci'); Run npm @('run','build') } finally { Pop-Location }
}
if (-not (Test-Path "$front\dist\index.html")) { throw 'frontend\dist missing - run without -SkipFrontend' }
Copy-Item "$front\dist" "$app\frontend\dist" -Recurse

# -- 2. Backend bundle (esbuild) -----------------------------------------------
Step 'Backend bundle'
if (-not (Test-Path "$here\node_modules\.bin\esbuild.cmd")) { Push-Location $here; try { Run npm @('install') } finally { Pop-Location } }
Push-Location $backend
try { if (-not (Test-Path node_modules)) { Run npm @('ci') } } finally { Pop-Location }
Run "$here\node_modules\.bin\esbuild.cmd" @(
  "$backend\src\main.js", '--bundle', '--platform=node', '--target=node24', '--format=cjs', '--minify',
  '--external:argon2', '--external:pg-native', "--outfile=$stage\app.js", '--log-level=warning')

# -- 3. Node SEA executable ----------------------------------------------------
Step 'Single executable (Node SEA)'
$node = (Get-Command node).Source
Push-Location $here
try {
  Run node @('--experimental-sea-config', 'sea-config.json')
  $exe = "$app\backend\s88x-backend.exe"
  Copy-Item $node $exe
  # Strip the Authenticode signature of node.exe if signtool exists (postject warns otherwise)
  $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match 'x64' } | Select-Object -Last 1
  if ($signtool) { & $signtool.FullName remove /s $exe 2>&1 | Out-Null }
  Run "$here\node_modules\.bin\postject.cmd" @($exe, 'NODE_SEA_BLOB', "$stage\sea-prep.blob",
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2')
} finally { Pop-Location }

# -- 4. Native module + assets that live next to the exe -----------------------
Step 'Native runtime + assets'
$nm = "$backend\node_modules"
$argonDst = "$app\backend\node_modules\argon2"
New-Item -ItemType Directory -Force "$argonDst\prebuilds" | Out-Null
Copy-Item "$nm\argon2\argon2.cjs", "$nm\argon2\package.json" $argonDst
Copy-Item "$nm\argon2\prebuilds\win32-x64" "$argonDst\prebuilds\win32-x64" -Recurse
foreach ($dep in 'node-gyp-build', '@phc\format') {   # argon2's only runtime requires
  $dst = "$app\backend\node_modules\$dep"
  New-Item -ItemType Directory -Force (Split-Path $dst -Parent) | Out-Null
  Copy-Item "$nm\$dep" $dst -Recurse
}
Copy-Item "$backend\src\assets\SIMIT_template.xlsm" "$app\backend\assets\"
if (Test-Path "$backend\data\breached-passwords.txt") { Copy-Item "$backend\data\breached-passwords.txt" "$app\backend\assets\" }

# -- 5. Smoke test the staged app ----------------------------------------------
if (-not $SkipSmokeTest) {
  Step 'Smoke test (staged exe against the dev database)'
  $port = 3077
  $cfg  = Join-Path $stage 'smoke.env'
  $dev  = Join-Path $backend '.env'
  if (-not (Test-Path $dev)) { throw "backend\.env needed for the smoke test (dev DB settings)" }
  (Get-Content $dev | Where-Object { $_ -notmatch '^\s*(PORT|HOST|NODE_ENV|COOKIE_SECURE)\s*=' }) + "PORT=$port", 'HOST=127.0.0.1' | Set-Content $cfg -Encoding ascii
  $env:S88X_CONFIG = $cfg
  $log = Join-Path $stage 'smoke.log'
  $p = Start-Process "$app\backend\s88x-backend.exe" -WorkingDirectory "$app\backend" -PassThru -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  try {
    $ok = $false
    for ($i = 0; $i -lt 60 -and -not $p.HasExited; $i++) {
      try { if ((Invoke-RestMethod "http://127.0.0.1:$port/api/healthz" -TimeoutSec 2).ok) { $ok = $true; break } } catch { Start-Sleep -Milliseconds 1000 }
    }
    if (-not $ok) { Get-Content $log, "$log.err" -ErrorAction SilentlyContinue | Write-Host; throw 'smoke test: backend did not become healthy' }
    $root = Invoke-WebRequest "http://127.0.0.1:$port/" -UseBasicParsing
    if ($root.Content -notmatch '<div id="root"') { throw 'smoke test: SPA index.html not served' }
    $deep = Invoke-WebRequest "http://127.0.0.1:$port/hw-config" -UseBasicParsing
    if ($deep.StatusCode -ne 200) { throw 'smoke test: SPA deep link failed' }
    # argon2 (native addon, loaded from next to the exe) is exercised by a bad login
    try { Invoke-WebRequest "http://127.0.0.1:$port/api/auth/login" -Method Post -ContentType 'application/json' -Body '{"email":"nobody","password":"x"}' -UseBasicParsing | Out-Null }
    catch { if ($_.Exception.Response.StatusCode.value__ -notin 400, 401, 403) { throw "smoke test: login endpoint returned $($_.Exception.Response.StatusCode.value__)" } }
    Write-Host 'smoke test passed' -ForegroundColor Green
  } finally {
    if (-not $p.HasExited) { Stop-Process $p -Force }
    Remove-Item Env:\S88X_CONFIG -ErrorAction SilentlyContinue
  }
}

if ($NoInstaller) { Write-Host "`nStaged app: $app" ; return }

# -- 6. Installer --------------------------------------------------------------
Step 'Installer (Inno Setup)'
$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup 6 not found (winget install JRSoftware.InnoSetup)' }
if (-not (Test-Path "$here\vendor\pgsql\bin\postgres.exe") -or -not (Test-Path "$here\vendor\nssm.exe")) { throw 'vendor\ incomplete - run .\fetch-deps.ps1' }
if (-not $SeedDump) { $SeedDump = "$here\seed\seed.dump" }
if (-not (Test-Path $SeedDump)) { throw "seed dump missing: $SeedDump - run .\make-seed.ps1" }
New-Item -ItemType Directory -Force "$here\dist" | Out-Null
Run $iscc @("/DAppVersion=$version", "/DStageDir=$app", "/DVendorDir=$here\vendor", "/DSeedDump=$SeedDump", "/O$here\dist", "$here\S88x.iss")
Write-Host "`nBuilt: $here\dist\S88x-Setup-$version.exe" -ForegroundColor Green
