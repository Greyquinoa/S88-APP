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
Migrations live in backend/migrations/enterprise-parity/ (NNN_name.up.sql + NNN_name.down.sql);
applied names are recorded in the table parity_migrations. From backend/:
    npm run migrate:parity -- status        # applied / pending
    npm run migrate:parity -- up            # apply pending
    npm run migrate:parity -- down          # revert the newest one
    npm run migrate:parity -- down 3        # revert the newest three
Down scripts only drop what the matching up script created. 001 leaves the pg_trgm
extension installed on purpose. Migrations are NOT applied automatically: run `up`
yourself (stop the app first if you want to avoid the brief index-build write lock).
