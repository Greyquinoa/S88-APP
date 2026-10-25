// src/auth/schema.js — additive migrations for auth. Safe to run on every start.
'use strict';
const { getDb } = require('../db');

const run = (sql, p = []) => getDb().prepare(sql).run(...p);

function monthStart(offset) {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
}
const ymd = (d) => d.toISOString().slice(0, 10);
const partName = (d) => `security_audit_log_y${d.getUTCFullYear()}m${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

// Monthly partitions so retention is a cheap DROP TABLE, never a DELETE.
async function ensureAuditPartitions(monthsAhead = 2) {
  for (let off = -1; off <= monthsAhead; off++) {
    const from = monthStart(off), to = monthStart(off + 1);
    await run(`CREATE TABLE IF NOT EXISTS ${partName(from)} PARTITION OF security_audit_log
               FOR VALUES FROM ('${ymd(from)}') TO ('${ymd(to)}')`);
  }
}

async function ensureAuthSchema() {
  await run(`CREATE TABLE IF NOT EXISTS users (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email               TEXT NOT NULL,
    display_name        TEXT NOT NULL DEFAULT '',
    password_hash       TEXT NOT NULL,
    role                TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    failed_login_count  INTEGER NOT NULL DEFAULT 0,
    locked_until        TIMESTAMPTZ,
    password_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by          UUID REFERENCES users(id),
    last_login_at       TIMESTAMPTZ
  )`);
  // Emails are stored trimmed + lowercased by the app; this index enforces
  // case-insensitive uniqueness even if something bypasses the app.
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON users (LOWER(email))`);

  await run(`CREATE TABLE IF NOT EXISTS sessions (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id),
    token_hash   TEXT NOT NULL,
    csrf_token   TEXT NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at   TIMESTAMPTZ NOT NULL,
    revoked_at   TIMESTAMPTZ,
    ip           TEXT,
    user_agent   TEXT
  )`);
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS uq_sessions_token_hash ON sessions(token_hash)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`);

  // NOTE: the pre-existing `audit_log` table is the project change-history log;
  // the security log is a separate table so that one is left untouched.
  await run(`CREATE TABLE IF NOT EXISTS security_audit_log (
    id             BIGSERIAL,
    at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actor_user_id  UUID,
    actor_email    TEXT,
    action         TEXT NOT NULL,
    target_type    TEXT,
    target_id      TEXT,
    ip             TEXT,
    user_agent     TEXT,
    outcome        TEXT NOT NULL CHECK (outcome IN ('success','failure')),
    details        JSONB,
    PRIMARY KEY (id, at)
  ) PARTITION BY RANGE (at)`);
  await run(`CREATE TABLE IF NOT EXISTS security_audit_log_default PARTITION OF security_audit_log DEFAULT`);
  await run(`CREATE INDEX IF NOT EXISTS idx_seclog_at ON security_audit_log(at)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_seclog_actor ON security_audit_log(actor_user_id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_seclog_action ON security_audit_log(action)`);
  await ensureAuditPartitions();

  // Existing `projects` table: ownership + soft delete. Additive and nullable.
  // Rows with owner_id NULL (pre-auth data) are visible to admins only until
  // assigned; create-admin backfills them to the first admin.
  await run(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS owner_id   UUID REFERENCES users(id)`);
  await run(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`);
  await run(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES users(id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id)`);

  // Project sharing: the admin picks which projects each user may use. The owner
  // (creator / responsible person) always has access in addition to any members.
  await run(`CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    UUID    NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
    added_by   UUID REFERENCES users(id),
    added_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (project_id, user_id)
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id)`);

  // Attribution: who created each import, including admins working in others' projects.
  for (const t of ['io_imports', 'hw_imports', 'eph_em_imports', 'sfc_imports']) {
    await run(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id)`);
  }
}

module.exports = { ensureAuthSchema, ensureAuditPartitions, partName };
