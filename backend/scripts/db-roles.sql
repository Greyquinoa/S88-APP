-- scripts/db-roles.sql — TEMPLATE for least-privilege database roles. Review, edit names/passwords,
-- and run as a superuser. Not executed automatically.
--
--   s88_migrator : owns the schema; runs the app once at deploy time (ensureSchema) and the
--                  maintenance jobs (audit-retention, purge-deleted-projects, create-admin).
--   s88_app      : what the running API connects as. No DDL, no superuser, and NO UPDATE/DELETE
--                  on the security audit log (append-only).
--
-- Run the API as s88_migrator once after each upgrade (so ensureSchema can ALTER/CREATE), then
-- switch the service back to s88_app.

CREATE ROLE s88_migrator LOGIN PASSWORD 'change-me-migrator';
CREATE ROLE s88_app      LOGIN PASSWORD 'change-me-app';
ALTER DATABASE s88_app OWNER TO s88_migrator;       -- adjust DB name

\c s88_app s88_migrator
GRANT USAGE ON SCHEMA public TO s88_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO s88_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO s88_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO s88_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO s88_app;

-- Audit log is append-only for the app role (partitions inherit nothing, so cover each one;
-- re-run after new monthly partitions appear, or let audit-retention.js run these as migrator).
REVOKE UPDATE, DELETE, TRUNCATE ON security_audit_log FROM s88_app;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
           JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'security_audit_log'
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM s88_app', r.relname);
  END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES FOR ROLE s88_migrator IN SCHEMA public REVOKE UPDATE, DELETE ON TABLES FROM s88_app;
