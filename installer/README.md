# S88x Windows installer

Builds `dist\S88x-Setup-<version>.exe`: compiled backend (Node SEA), bundled PostgreSQL 18,
two auto-start Windows services, desktop shortcut that opens the app in a browser app window.

## Build (dev machine)

Prerequisites: Node 24+, Inno Setup 6 (`winget install JRSoftware.InnoSetup`), internet once for NSSM.

```powershell
cd installer
.\fetch-deps.ps1        # vendor\pgsql (copied from G:\pgSQL by default) + vendor\nssm.exe
.\make-seed.ps1         # seed\seed.dump from the dev DB (default keeps project "PharmaHub" only)
.\build.ps1             # frontend build, esbuild + SEA exe, smoke test, Inno Setup
.\build.ps1 -SkipFrontend -NoInstaller   # quick: staged app + smoke test only
```

The version comes from `backend\package.json`. Bump it for every release.

## What gets installed

| Where | What |
|---|---|
| `C:\Program Files\S88x\backend` | `s88x-backend.exe` (+ `node_modules\argon2` native addon, `assets\`) |
| `C:\Program Files\S88x\frontend\dist` | built SPA, served by the backend |
| `C:\Program Files\S88x\pgsql` | PostgreSQL binaries |
| `C:\ProgramData\S88x\pgdata` | database cluster (never touched by upgrades) |
| `C:\ProgramData\S88x\config\.env` | ports, DB password, `AUTH_PEPPER` (generated at install) |
| `C:\ProgramData\S88x\{logs,backups,secure}` | logs, pre-upgrade dumps, PG superuser secret |

Services: `S88xPostgres` (NetworkService, localhost only, default port 5433) and
`S88xBackend` (NSSM, LocalService, depends on Postgres, default port 3001).
Both ports are configurable at install time and later via Start menu > "Change S88x ports".

## Silent install / upgrade

```
S88x-Setup-1.0.0.exe /VERYSILENT /SUPPRESSMSGBOXES /ADMINUSER=admin /ADMINPASS=... /PORT=3001 /PGPORT=5433 /FIREWALL=1
```

Running a newer setup over an existing install upgrades it: backend stopped, `backups\<ts>-v<old>.dump`
written (upgrade is **aborted** if that fails; newest 5 kept), files replaced, services restarted.
The seed is never re-applied (marker `pgdata\.restored`), `.env` is never overwritten.

## Rules for schema changes (data must never be lost)

There is no separate migration tool: `ensureSchema()` (`backend\src\db.js`) and `ensureAuthSchema()`
run on every backend start and are the migrations.

1. Only additive, idempotent statements: `CREATE ... IF NOT EXISTS`, `addColumnIfMissing`, nullable columns / defaults.
2. Backfills go in there too and must be safe on populated tables.
3. No DROP/RENAME in the same release that stops using something - remove it one release later.
4. Never rewrite history of a shipped change; add a new statement.
5. If `ensureSchema()` throws the backend logs it (`logs\backend.log`) and exits; the service keeps retrying.
   Roll back with `scripts\restore-backup.ps1 -Latest` and reinstall the previous version.

## PostgreSQL version policy

Minor upgrades (18.x): replace `vendor\pgsql`, rebuild; the data directory stays compatible.
A **major** upgrade needs `pg_upgrade` or dump/restore - treat it as its own, separately tested release.
The seed must be dumped with the bundled major version.

## Backup / restore by hand (elevated PowerShell)

```powershell
& "C:\Program Files\S88x\scripts\backup-db.ps1"
& "C:\Program Files\S88x\scripts\restore-backup.ps1" -Latest      # or -File <dump>
```

## Operations

* Create another administrator: `s88x-backend.exe --create-admin` (with `S88X_CONFIG` set to the `.env` path).
* Logs: `C:\ProgramData\S88x\logs` (`install.log`, `backend.log`; PostgreSQL logs in `pgdata\log`).
* HTTPS: set `TLS_CERT_FILE` / `TLS_KEY_FILE` (and `COOKIE_SECURE=true`) in `.env`, restart `S88xBackend`.
* Uninstall keeps `C:\ProgramData\S88x` unless you answer Yes to the data-deletion prompt.

## Release checklist

1. Install the previous release on a clean VM, create data.
2. Run the new setup over it; verify data intact, new schema applied, a backup exists, `.env` unchanged.
3. Run the same setup twice; reboot; check both services auto-start and the shortcut works.
4. Simulate a failing `ensureSchema()`: error in `backend.log`, `restore-backup.ps1` recovers.
5. Not yet automated: code signing (unsigned exe/installer trigger SmartScreen warnings).
