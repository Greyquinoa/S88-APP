# Rollback – enterprise-parity work

Return points
- Git tag:    pre-enterprise-parity-20261025-1941
- Work branch: feature/enterprise-parity
- DB dump:    backups/pre-enterprise-parity-20261025-1941.dump (git-ignored, local only)
- DB: local PostgreSQL `s88_app` (connection from backend/.env). PG tools: G:\pgSQL\bin

## (a) Code
    git checkout main                      # abandon the branch, keep it for reference
    # or restore exactly to the tag on a fresh branch:
    git checkout -b rollback-from-parity pre-enterprise-parity-20261025-1941
    # hard reset of main (destructive; only if you really want it):
    git checkout main && git reset --hard pre-enterprise-parity-20261025-1941

## (b) Database (destructive: replaces current contents)
PowerShell:
    $env:Path = "G:\pgSQL\bin;" + $env:Path
    # load PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE from backend\.env first
    pg_restore --list backups\pre-enterprise-parity-20261025-1941.dump | Select-Object -First 5
    pg_restore --clean --if-exists --no-owner -d $env:PGDATABASE backups\pre-enterprise-parity-20261025-1941.dump

## (c) Down-migrations
Migrations added by this work live in backend/migrations/enterprise-parity/ (NNN_name.up.sql / .down.sql).
Run the down scripts in reverse numeric order, e.g.:
    psql -d $env:PGDATABASE -v ON_ERROR_STOP=1 -f backend/migrations/enterprise-parity/002_xxx.down.sql
(Runner command will be added here once the first migration exists.)
