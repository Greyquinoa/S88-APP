// src/db.js — Postgres via pg (node-postgres)
'use strict';
const { AsyncLocalStorage } = require('async_hooks');
require('./runtime'); // loads the .env (dev: backend/.env, installed: ProgramData\S88x\config\.env)

const { Pool } = require('pg');

let _pool = null;
const _txStorage = new AsyncLocalStorage();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function initDb() {
  if (_pool) return _pool;
  _pool = new Pool({
    host:     process.env.PGHOST || 'localhost',
    port:     Number(process.env.PGPORT) || 5432,
    user:     process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || '',
    database: process.env.PGDATABASE || 's88_app',
    // TLS is opt-in (PGSSL=true); a local bundled Postgres has none.
    ssl:      process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
  });
  // Tolerate Postgres still starting (e.g. right after boot).
  const deadline = Date.now() + (Number(process.env.DB_CONNECT_TIMEOUT_SEC) || 60) * 1000;
  for (let delay = 500; ; delay = Math.min(delay * 2, 5000)) {
    try { await _pool.query('SELECT 1'); break; }
    catch (e) {
      // Only "server not up yet" is worth waiting for; bad credentials / missing DB are permanent.
      const transient = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', '57P03', '53300'].includes(e.code)
        || /starting up|Connection terminated|timeout/i.test(e.message);
      if (!transient || Date.now() + delay > deadline) throw e;
      console.warn(`[DB] Not ready (${e.code || e.message}) — retrying in ${delay} ms`);
      await sleep(delay);
    }
  }
  console.log(`[DB] Connected — postgres://${process.env.PGHOST || 'localhost'}:${process.env.PGPORT || 5432}/${process.env.PGDATABASE || 's88_app'}`);
  return _pool;
}

// ── Helper: translate `?` positional placeholders to $1, $2, ... ──────────────
const _placeholderCache = new Map();
function toPgSql(sql) {
  let cached = _placeholderCache.get(sql);
  if (cached) return cached;
  let i = 0;
  const converted = sql.replace(/\?/g, () => `$${++i}`);
  _placeholderCache.set(sql, converted);
  return converted;
}

function needsReturningId(sql) {
  return /^\s*INSERT\s+INTO/i.test(sql) && !/\bRETURNING\b/i.test(sql);
}

function currentExecutor() {
  return _txStorage.getStore() || _pool;
}

async function rawRun(sql, params = []) {
  const executor = currentExecutor();
  let pgSql = toPgSql(sql);
  const appendReturning = needsReturningId(sql);
  if (appendReturning) pgSql = `${pgSql} RETURNING id`;
  const result = await executor.query(pgSql, params);
  return {
    lastInsertRowid: appendReturning ? (result.rows[0]?.id ?? 0) : undefined,
    rowCount: result.rowCount,
    rows: result.rows,
  };
}

async function rawAll(sql, params = []) {
  const executor = currentExecutor();
  const result = await executor.query(toPgSql(sql), params);
  return result.rows;
}

async function rawGet(sql, params = []) {
  const executor = currentExecutor();
  const result = await executor.query(toPgSql(sql), params);
  return result.rows[0];
}

// ── Public DB interface ───────────────────────────────────────────────────────
function getDb() {
  if (!_pool) throw new Error('DB not initialised — call initDb() first');

  return {
    prepare(sql) {
      return {
        run: async (...params) => rawRun(sql, params.flat()),
        all: async (...params) => rawAll(sql, params.flat()),
        get: async (...params) => rawGet(sql, params.flat()),
      };
    },

    transaction(fn) {
      return async (...args) => {
        const client = await _pool.connect();
        try {
          await client.query('BEGIN');
          const result = await _txStorage.run(client, () => fn(...args));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          try { await client.query('ROLLBACK'); } catch (_) {}
          throw err;
        } finally {
          client.release();
        }
      };
    },
  };
}

// ── Schema introspection helper (replaces PRAGMA table_info) ──────────────────
async function tableColumns(tableName) {
  const rows = await rawAll(
    `SELECT column_name AS name FROM information_schema.columns WHERE table_name = ?`,
    [tableName]
  );
  return rows.map(r => r.name);
}

async function columnExists(table, column) {
  const cols = await tableColumns(table);
  return cols.includes(column);
}

async function addColumnIfMissing(table, column, ddl) {
  const cols = await tableColumns(table);
  if (!cols.includes(column)) {
    await rawRun(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

// ── Schema ────────────────────────────────────────────────────────────────────
async function ensureSchema() {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS lib_cm_types (
      id            SERIAL PRIMARY KEY,
      name          TEXT NOT NULL,
      cm_type       TEXT,
      comment       TEXT,
      sampling_time TEXT,
      loaded_at     TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS lib_blocks (
      id          SERIAL PRIMARY KEY,
      cm_type_id  INTEGER NOT NULL,
      name        TEXT NOT NULL,
      comment     TEXT,
      optional    BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order  INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS lib_variables (
      id          SERIAL PRIMARY KEY,
      block_id    INTEGER NOT NULL,
      lib_id      TEXT NOT NULL,
      name        TEXT NOT NULL,
      dir         TEXT,
      dtype       TEXT,
      val         TEXT,
      comment     TEXT,
      vtype       TEXT,
      enumeration TEXT,
      negation    BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order  INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS lib_var_links (
      id             SERIAL PRIMARY KEY,
      var_id         INTEGER NOT NULL,
      target_lib_id  TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS lib_messages (
      id         SERIAL PRIMARY KEY,
      block_id   INTEGER NOT NULL,
      name       TEXT NOT NULL,
      batch      TEXT,
      cls        TEXT,
      event      TEXT,
      origin     TEXT,
      osarea     TEXT,
      prio       TEXT,
      ack        BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS lib_em_roles (
      id          SERIAL PRIMARY KEY,
      cm_type_id  INTEGER NOT NULL,
      role        TEXT NOT NULL,
      sort_order  INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_em_roles_cm ON lib_em_roles(cm_type_id)`,
    // Append-only change history for project data (pilot: Library module).
    // No UPDATE/DELETE statement against this table exists anywhere in the
    // codebase — do not add one. See services/auditLog.js.
    `CREATE TABLE IF NOT EXISTS audit_log (
      id            BIGSERIAL PRIMARY KEY,
      project_id    INTEGER,
      batch_id      UUID,
      entity_type   TEXT NOT NULL,
      entity_id     INTEGER NOT NULL,
      action        TEXT NOT NULL,
      field_changes JSONB,
      description   TEXT NOT NULL,
      changed_by    TEXT NOT NULL DEFAULT 'System',
      reason        TEXT,
      source        TEXT NOT NULL,
      changed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_audit_entity      ON audit_log(entity_type, entity_id)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_batch       ON audit_log(batch_id)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_changed_at  ON audit_log(changed_at)`,
    `CREATE TABLE IF NOT EXISTS audit_generations (
      id             SERIAL PRIMARY KEY,
      project_name   TEXT NOT NULL,
      generated_by   TEXT,
      generated_at   TIMESTAMPTZ DEFAULT NOW(),
      instance_count INTEGER,
      block_count    INTEGER,
      var_count      INTEGER,
      msg_count      INTEGER,
      link_count     INTEGER,
      xml_size_kb    REAL
    )`,
    `CREATE TABLE IF NOT EXISTS audit_instances (
      id             SERIAL PRIMARY KEY,
      generation_id  INTEGER NOT NULL,
      cm_type        TEXT NOT NULL,
      instance_name  TEXT NOT NULL,
      sampling_time  TEXT,
      enabled_blocks TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS projects (
      id         SERIAL PRIMARY KEY,
      name       TEXT NOT NULL UNIQUE,
      comment    TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS project_instances (
      id            SERIAL PRIMARY KEY,
      project_id    INTEGER NOT NULL,
      cm_type       TEXT NOT NULL,
      instance_name TEXT NOT NULL,
      sampling_time TEXT,
      sort_order    INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS project_cmt_profiles (
      id             SERIAL PRIMARY KEY,
      project_id     INTEGER NOT NULL,
      cm_type        TEXT NOT NULL,
      enabled_blocks TEXT NOT NULL,
      UNIQUE (project_id, cm_type)
    )`,
    `CREATE TABLE IF NOT EXISTS project_user_projects (
      id          SERIAL PRIMARY KEY,
      project_id  INTEGER NOT NULL,
      name        TEXT NOT NULL,
      sort_order  INTEGER NOT NULL DEFAULT 0,
      UNIQUE (project_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS project_hierarchy_folders (
      id          SERIAL PRIMARY KEY,
      project_id  INTEGER NOT NULL,
      parent_id   INTEGER,
      name        TEXT NOT NULL,
      s88_type    TEXT,
      sort_order  INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_blocks_cm   ON lib_blocks(cm_type_id)`,
    `CREATE INDEX IF NOT EXISTS idx_vars_block  ON lib_variables(block_id)`,
    `CREATE INDEX IF NOT EXISTS idx_links_var   ON lib_var_links(var_id)`,
    `CREATE INDEX IF NOT EXISTS idx_msgs_block  ON lib_messages(block_id)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_date  ON audit_generations(generated_at)`,
    `CREATE INDEX IF NOT EXISTS idx_pi_proj     ON project_instances(project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_pcp_proj    ON project_cmt_profiles(project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_pup_proj    ON project_user_projects(project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_phf_proj    ON project_hierarchy_folders(project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_phf_parent  ON project_hierarchy_folders(parent_id)`,

    // ── Unit Type System ──────────────────────────────────────────────────────
    `CREATE TABLE IF NOT EXISTS unit_types (
      id          SERIAL PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT,
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS unit_type_members (
      id               SERIAL PRIMARY KEY,
      unit_type_id     INTEGER NOT NULL REFERENCES unit_types(id),
      alias            TEXT NOT NULL,
      cm_type_name     TEXT NOT NULL,
      hierarchy_folder TEXT,
      sort_order       INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS unit_type_member_roles (
      id             SERIAL PRIMARY KEY,
      member_id      INTEGER NOT NULL REFERENCES unit_type_members(id),
      role           TEXT NOT NULL,
      assigned_alias TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS unit_instances (
      id           SERIAL PRIMARY KEY,
      project_id   INTEGER NOT NULL REFERENCES projects(id),
      unit_type_id INTEGER NOT NULL REFERENCES unit_types(id),
      unit_name    TEXT NOT NULL,
      sort_order   INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_utm_unit   ON unit_type_members(unit_type_id)`,
    `CREATE INDEX IF NOT EXISTS idx_utmr_mem   ON unit_type_member_roles(member_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ui_proj    ON unit_instances(project_id)`,

    // ── Composite CM Type System ──────────────────────────────────────────────
    `CREATE TABLE IF NOT EXISTS composite_cm_types (
      id          SERIAL PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT,
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS composite_cm_members (
      id               SERIAL PRIMARY KEY,
      composite_id     INTEGER NOT NULL REFERENCES composite_cm_types(id),
      cm_type_name     TEXT NOT NULL,
      hierarchy_folder TEXT NOT NULL DEFAULT 'CM',
      name_prefix      TEXT NOT NULL DEFAULT '',
      name_suffix      TEXT NOT NULL DEFAULT '',
      is_primary       BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order       INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ccm_comp    ON composite_cm_members(composite_id)`,

    `CREATE TABLE IF NOT EXISTS composite_cm_connections (
      id                SERIAL PRIMARY KEY,
      composite_id      INTEGER NOT NULL REFERENCES composite_cm_types(id),
      from_member_idx   INTEGER NOT NULL,
      from_var_name     TEXT NOT NULL,
      to_member_idx     INTEGER NOT NULL,
      to_var_name       TEXT NOT NULL,
      sort_order        INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ccc_comp ON composite_cm_connections(composite_id)`,

    `CREATE TABLE IF NOT EXISTS unit_type_member_connections (
      id                SERIAL PRIMARY KEY,
      unit_type_id      INTEGER NOT NULL REFERENCES unit_types(id) ON DELETE CASCADE,
      from_alias        TEXT NOT NULL,
      from_sub_idx      INTEGER NOT NULL DEFAULT 0,
      from_var_name     TEXT NOT NULL,
      to_alias          TEXT NOT NULL,
      to_sub_idx        INTEGER NOT NULL DEFAULT 0,
      to_var_name       TEXT NOT NULL,
      conn_type         TEXT NOT NULL DEFAULT 'interconnection',
      static_value      TEXT,
      sort_order        INTEGER NOT NULL DEFAULT 0,
      created_at        TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_utmc_unit ON unit_type_member_connections(unit_type_id)`,

    `CREATE TABLE IF NOT EXISTS unit_resolved_connections (
      id                SERIAL PRIMARY KEY,
      project_id        INTEGER NOT NULL REFERENCES projects(id),
      unit_instance_id  INTEGER NOT NULL,
      from_instance     TEXT NOT NULL,
      from_var_name     TEXT NOT NULL,
      to_instance       TEXT NOT NULL,
      to_var_name       TEXT NOT NULL,
      conn_type         TEXT NOT NULL DEFAULT 'interconnection',
      static_value      TEXT,
      user_project      TEXT,
      sort_order        INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_urc_proj ON unit_resolved_connections(project_id)`,
  ];

  for (const s of stmts) await rawRun(s);

  // Migrations: add columns to project_instances if missing
  await addColumnIfMissing('project_instances', 'user_project', 'user_project TEXT');
  await addColumnIfMissing('project_instances', 'folder_id', 'folder_id INTEGER');
  await addColumnIfMissing('project_instances', 'role_assignments', 'role_assignments TEXT');

  // Migrations: add role_kind to lib_em_roles if missing (EPH uses EquipmentModuleAssignment)
  await addColumnIfMissing('lib_em_roles', 'role_kind', `role_kind TEXT NOT NULL DEFAULT 'cm'`);

  // Migrations: add source_unit_instance_id to project_instances and project_hierarchy_folders
  await addColumnIfMissing('project_instances', 'source_unit_instance_id', 'source_unit_instance_id INTEGER');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_pi_srcui ON project_instances(source_unit_instance_id)');

  await addColumnIfMissing('project_hierarchy_folders', 'source_unit_instance_id', 'source_unit_instance_id INTEGER');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_phf_srcui ON project_hierarchy_folders(source_unit_instance_id)');

  // Migrations: add description to project_hierarchy_folders
  await addColumnIfMissing('project_hierarchy_folders', 'description', 'description TEXT');

  // Migrations: add user_project + parent_path to unit_instances
  await addColumnIfMissing('unit_instances', 'user_project', 'user_project TEXT');
  await addColumnIfMissing('unit_instances', 'parent_path', 'parent_path TEXT');

  // Migration: add composite_cm_id to unit_type_members
  await addColumnIfMissing('unit_type_members', 'composite_cm_id', 'composite_cm_id INTEGER');

  // Migration: separator inserted between unit name and member alias in derived instance names.
  await addColumnIfMissing('unit_types', 'name_separator', `name_separator TEXT NOT NULL DEFAULT '_'`);

  // Migration: add instantiation scope to composite_cm_members.
  await addColumnIfMissing('composite_cm_members', 'scope', `scope TEXT NOT NULL DEFAULT 'unit'`);

  // Migration: add role assignments to composite_cm_members (for EM/EPH types)
  await addColumnIfMissing('composite_cm_members', 'roles', 'roles JSONB');

  // Migration: extend unit_type_member_roles to address composite sub-members.
  await addColumnIfMissing('unit_type_member_roles', 'source_member_idx', 'source_member_idx INTEGER NOT NULL DEFAULT 0');
  await addColumnIfMissing('unit_type_member_roles', 'target_member_idx', 'target_member_idx INTEGER NOT NULL DEFAULT 0');

  // Migrations: add composite wiring metadata to project_instances.
  // composite_group_id is a client-generated grouping token (Date.now()), which
  // exceeds INT4 range — must be BIGINT. Older DBs created it as INTEGER, so widen it.
  await addColumnIfMissing('project_instances', 'composite_group_id', 'composite_group_id BIGINT');
  await addColumnIfMissing('project_instances', 'composite_id', 'composite_id INTEGER');
  await addColumnIfMissing('project_instances', 'member_idx', 'member_idx INTEGER');
  await rawRun(`ALTER TABLE project_instances ALTER COLUMN composite_group_id TYPE BIGINT`).catch(() => {});


  // Migration: add conn_type + static_value to composite_cm_connections
  await addColumnIfMissing('composite_cm_connections', 'conn_type', `conn_type TEXT NOT NULL DEFAULT 'interconnection'`);
  await addColumnIfMissing('composite_cm_connections', 'static_value', `static_value TEXT`);

  // Migration: add is_matrix flag + matrix tables to composite CM
  await addColumnIfMissing('composite_cm_types', 'is_matrix', `is_matrix BOOLEAN NOT NULL DEFAULT FALSE`);
  await rawRun(`CREATE TABLE IF NOT EXISTS composite_matrix_columns (
    id           SERIAL PRIMARY KEY,
    composite_id INTEGER NOT NULL REFERENCES composite_cm_types(id),
    column_name  TEXT NOT NULL,
    sort_order   INTEGER NOT NULL DEFAULT 0
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_cmc_comp ON composite_matrix_columns(composite_id)`);
  await rawRun(`CREATE TABLE IF NOT EXISTS composite_matrix_modes (
    id           SERIAL PRIMARY KEY,
    composite_id INTEGER NOT NULL REFERENCES composite_cm_types(id),
    mode_nr      INTEGER NOT NULL,
    mode_name    TEXT NOT NULL DEFAULT '',
    sort_order   INTEGER NOT NULL DEFAULT 0
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_cmm_comp ON composite_matrix_modes(composite_id)`);
  await rawRun(`CREATE TABLE IF NOT EXISTS composite_matrix_cells (
    id           SERIAL PRIMARY KEY,
    mode_id      INTEGER NOT NULL REFERENCES composite_matrix_modes(id),
    column_name  TEXT NOT NULL,
    value        INTEGER NOT NULL DEFAULT 0,
    UNIQUE(mode_id, column_name)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_cmc_mode ON composite_matrix_cells(mode_id)`);

  // Migration: valve sequencing (IEMT_SEQ) — optional per matrix composite.
  // Steps are keyed like the matrix cells (mode row × valve column); step 0 or a
  // missing row means "not in the sequence". ON DELETE CASCADE so every existing
  // matrix-delete path cleans these up without having to know about them.
  // All flags default to off, so composites saved before this feature emit no
  // IEMT_SEQ block and behave exactly as before.
  await addColumnIfMissing('composite_cm_types', 'seq_enabled',        `seq_enabled BOOLEAN NOT NULL DEFAULT FALSE`);
  await addColumnIfMissing('composite_cm_types', 'seq_allow_parallel', `seq_allow_parallel BOOLEAN NOT NULL DEFAULT FALSE`);
  await addColumnIfMissing('composite_cm_types', 'seq_gaps_error',     `seq_gaps_error BOOLEAN NOT NULL DEFAULT FALSE`);
  await rawRun(`CREATE TABLE IF NOT EXISTS composite_matrix_steps (
    id           SERIAL PRIMARY KEY,
    mode_id      INTEGER NOT NULL REFERENCES composite_matrix_modes(id) ON DELETE CASCADE,
    column_name  TEXT NOT NULL,
    step         INTEGER NOT NULL DEFAULT 0,
    UNIQUE(mode_id, column_name)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_cms_mode ON composite_matrix_steps(mode_id)`);

  // Migration: add id column to composite_matrix_cells if missing (was using composite PK before)
  {
    const cellCols = await tableColumns('composite_matrix_cells');
    if (!cellCols.includes('id')) {
      try {
        // Drop the old composite primary key constraint
        await rawRun('ALTER TABLE composite_matrix_cells DROP CONSTRAINT IF EXISTS composite_matrix_cells_pkey');
        // Add the id column as the new primary key
        await rawRun('ALTER TABLE composite_matrix_cells ADD COLUMN id SERIAL PRIMARY KEY');
        // Add unique constraint for the old composite key
        await rawRun('ALTER TABLE composite_matrix_cells ADD CONSTRAINT composite_matrix_cells_mode_id_column_name_key UNIQUE(mode_id, column_name)');
        console.log('[DB] Migration: Added id column to composite_matrix_cells');
      } catch (e) {
        console.log('[DB] Migration: composite_matrix_cells already has id or constraint error:', e.message);
      }
    }
  }

  // Migration: add is_valid to lib_variables (marks a variable as exposed for composite wiring)
  await addColumnIfMissing('lib_variables', 'is_valid', 'is_valid BOOLEAN NOT NULL DEFAULT FALSE');

  // Migration: structured location/object columns on audit_log (grid display support)
  await addColumnIfMissing('audit_log', 'location', 'location TEXT');
  await addColumnIfMissing('audit_log', 'object_label', 'object_label TEXT');
  await addColumnIfMissing('audit_log', 'context_cm_type', 'context_cm_type TEXT');

  // Migration: durable string identity for entities whose row id is not stable.
  // project_instances is wiped and reinserted on every project save, so entity_id
  // cannot identify an instance across saves — entity_key holds instance_name.
  // Library rows leave it NULL and keep using entity_id.
  await addColumnIfMissing('audit_log', 'entity_key', 'entity_key TEXT');
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_audit_entity_key ON audit_log(entity_key)`);

  // Migration: add project_config table (per-project PCS7 hardware IDs)
  await rawRun(`CREATE TABLE IF NOT EXISTS project_config (
    id               SERIAL PRIMARY KEY,
    project_id       INTEGER NOT NULL UNIQUE REFERENCES projects(id),
    project_name     TEXT,
    project_id_val   TEXT,
    device_name      TEXT,
    device_id        TEXT,
    cpu_id           TEXT,
    process_cell     TEXT,
    process_cell_id  TEXT,
    unit_name        TEXT,
    unit_id          TEXT,
    cm_folder_id     TEXT,
    export_user      TEXT,
    unit_author      TEXT,
    updated_at       TIMESTAMPTZ DEFAULT NOW()
  )`);

  // Per-device hardware IDs from the user project's PCS7 export. One config
  // upload covers a whole user project, which may contain several controllers
  // (AS01 + AS02), each with its own rack / CPU / IOTag folder. The project-level
  // fields stay in project_config; only the repeating per-device IDs live here.
  await rawRun(`CREATE TABLE IF NOT EXISTS project_config_devices (
    id           SERIAL PRIMARY KEY,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    user_project TEXT,
    device_name  TEXT,
    device_id    TEXT,
    cpu_id       TEXT,
    rack_id      TEXT,
    iotag_id     TEXT,
    sort_order   INTEGER DEFAULT 0,
    updated_at   TIMESTAMPTZ DEFAULT NOW()
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_pcd_proj_userproj
    ON project_config_devices(project_id, user_project)`);

  // ── IO Import System ──────────────────────────────────────────────
  const ioStmts = [
    `CREATE TABLE IF NOT EXISTS io_imports (
      id              SERIAL PRIMARY KEY,
      project_id      INTEGER NOT NULL REFERENCES projects(id),
      file_name       TEXT NOT NULL,
      file_size_bytes INTEGER,
      sheet_name      TEXT,
      total_rows      INTEGER,
      valid_rows      INTEGER DEFAULT 0,
      invalid_rows    INTEGER DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'pending',
      imported_by     TEXT,
      imported_at     TIMESTAMPTZ DEFAULT NOW(),
      column_map_id   INTEGER,
      function_map_id INTEGER,
      notes           TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS io_tags (
      id                 SERIAL PRIMARY KEY,
      import_id          INTEGER NOT NULL REFERENCES io_imports(id),
      row_number         INTEGER NOT NULL,
      raw_data           TEXT NOT NULL,
      tag_name           TEXT,
      function_val       TEXT,
      description        TEXT,
      signal_type        TEXT,
      area               TEXT,
      process_cell       TEXT,
      unit_id            TEXT,
      equipment_module   TEXT,
      assigned_cm_type   TEXT,
      assignment_status  TEXT DEFAULT 'pending',
      assigned_by        TEXT,
      assigned_at        TEXT,
      override_reason    TEXT,
      hierarchy_node_id  INTEGER,
      validation_status  TEXT DEFAULT 'unchecked',
      validation_flags   TEXT,
      created_at         TIMESTAMPTZ DEFAULT NOW(),
      updated_at         TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS io_column_mappings (
      id          SERIAL PRIMARY KEY,
      project_id  INTEGER NOT NULL REFERENCES projects(id),
      name        TEXT NOT NULL,
      description TEXT,
      mappings    TEXT NOT NULL DEFAULT '{}',
      created_at  TIMESTAMPTZ DEFAULT NOW(),
      updated_at  TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(project_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS io_hierarchy_configs (
      id                    SERIAL PRIMARY KEY,
      project_id            INTEGER NOT NULL REFERENCES projects(id),
      column_map_id         INTEGER NOT NULL REFERENCES io_column_mappings(id),
      process_cell_col      TEXT,
      unit_col              TEXT,
      equipment_module_col  TEXT,
      area_col              TEXT,
      cm_group_rule         TEXT DEFAULT 'by_tag'
    )`,
    `CREATE TABLE IF NOT EXISTS io_function_map_configs (
      id          SERIAL PRIMARY KEY,
      project_id  INTEGER NOT NULL REFERENCES projects(id),
      name        TEXT NOT NULL,
      description TEXT,
      created_at  TIMESTAMPTZ DEFAULT NOW(),
      updated_at  TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(project_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS io_function_mappings (
      id             SERIAL PRIMARY KEY,
      config_id      INTEGER NOT NULL REFERENCES io_function_map_configs(id),
      function_value TEXT NOT NULL,
      cm_type_name   TEXT NOT NULL,
      priority       INTEGER DEFAULT 0,
      match_mode     TEXT DEFAULT 'exact',
      match_pattern  TEXT,
      notes          TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS io_hierarchy_nodes (
      id                 SERIAL PRIMARY KEY,
      import_id          INTEGER NOT NULL REFERENCES io_imports(id),
      parent_id          INTEGER REFERENCES io_hierarchy_nodes(id),
      level              TEXT NOT NULL,
      name               TEXT NOT NULL,
      s88_type           TEXT,
      sort_order         INTEGER DEFAULT 0,
      promoted           BOOLEAN DEFAULT FALSE,
      promoted_folder_id INTEGER
    )`,
    `CREATE TABLE IF NOT EXISTS io_validation_log (
      id          SERIAL PRIMARY KEY,
      import_id   INTEGER NOT NULL REFERENCES io_imports(id),
      tag_id      INTEGER,
      rule_code   TEXT NOT NULL,
      severity    TEXT NOT NULL,
      message     TEXT NOT NULL,
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS io_audit_trail (
      id          SERIAL PRIMARY KEY,
      import_id   INTEGER NOT NULL REFERENCES io_imports(id),
      tag_id      INTEGER,
      action      TEXT NOT NULL,
      actor       TEXT,
      before_val  TEXT,
      after_val   TEXT,
      reason      TEXT,
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_iotags_import   ON io_tags(import_id)`,
    `CREATE INDEX IF NOT EXISTS idx_iotags_tag      ON io_tags(tag_name)`,
    `CREATE INDEX IF NOT EXISTS idx_iotags_function ON io_tags(function_val)`,
    `CREATE INDEX IF NOT EXISTS idx_iotags_status   ON io_tags(assignment_status)`,
    `CREATE INDEX IF NOT EXISTS idx_iotags_hier     ON io_tags(hierarchy_node_id)`,
    `CREATE INDEX IF NOT EXISTS idx_iofm_config     ON io_function_mappings(config_id)`,
    `CREATE INDEX IF NOT EXISTS idx_iohn_import     ON io_hierarchy_nodes(import_id)`,
    `CREATE INDEX IF NOT EXISTS idx_iohn_parent     ON io_hierarchy_nodes(parent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ioimports_proj  ON io_imports(project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_iovlog_import   ON io_validation_log(import_id)`,
  ];
  for (const s of ioStmts) await rawRun(s);

  // Migration: add project_id to IO mapping config tables (PASS 2 scoping)
  // Guard: only run if project_id column doesn't exist, to avoid re-running on every startup
  const ioCmHasProjectId = await columnExists('io_column_mappings', 'project_id');
  if (!ioCmHasProjectId) {
    // First, add the project_id column to all IO mapping tables (nullable for now)
    await rawRun('ALTER TABLE io_column_mappings ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');
    await rawRun('ALTER TABLE io_function_map_configs ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');
    await rawRun('ALTER TABLE io_hierarchy_configs ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');

    // Clone existing global mapping configs into every project
    const projects = await rawAll('SELECT id FROM projects ORDER BY id');

    // io_column_mappings: no child tables to remap, just insert direct clones
    const globalCms = await rawAll('SELECT id, name, description, mappings, included, created_at, updated_at FROM io_column_mappings WHERE project_id IS NULL');
    for (const proj of projects) {
      for (const cm of globalCms) {
        await rawRun(
          `INSERT INTO io_column_mappings (project_id, name, description, mappings, included, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [proj.id, cm.name, cm.description, cm.mappings, cm.included, cm.created_at, cm.updated_at]
        );
      }
    }

    // io_function_map_configs + io_function_mappings: must remap config_id FKs
    const globalFmcs = await rawAll('SELECT id, name, description, created_at, updated_at FROM io_function_map_configs WHERE project_id IS NULL');
    for (const proj of projects) {
      const fmcIdMap = new Map(); // old id -> new id per project
      for (const fmc of globalFmcs) {
        const newFmcRes = await rawRun(
          `INSERT INTO io_function_map_configs (project_id, name, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?) RETURNING id`,
          [proj.id, fmc.name, fmc.description, fmc.created_at, fmc.updated_at]
        );
        const newFmcId = newFmcRes.lastInsertRowid;
        fmcIdMap.set(fmc.id, newFmcId);

        // Clone child mappings with remapped config_id
        const mappings = await rawAll('SELECT function_value, cm_type_name, priority, match_mode, match_pattern, notes FROM io_function_mappings WHERE config_id = ?', [fmc.id]);
        for (const m of mappings) {
          await rawRun(
            `INSERT INTO io_function_mappings (config_id, function_value, cm_type_name, priority, match_mode, match_pattern, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [newFmcId, m.function_value, m.cm_type_name, m.priority, m.match_mode, m.match_pattern, m.notes]
          );
        }
      }
    }

    // io_hierarchy_configs: must remap column_map_id FKs
    const globalHcs = await rawAll('SELECT id, column_map_id, process_cell_col, unit_col, equipment_module_col, area_col, cm_group_rule FROM io_hierarchy_configs WHERE project_id IS NULL');
    for (const proj of projects) {
      // Build a mapping of global column_map_id -> per-project ids
      const cmIdMap = new Map();
      const globalCmRows = await rawAll('SELECT id FROM io_column_mappings WHERE project_id IS NULL');
      const projCmRows = await rawAll('SELECT id FROM io_column_mappings WHERE project_id = ? ORDER BY name', [proj.id]);
      // Assume order matches when cloned; safer to match by name
      const globalCmsByName = await rawAll('SELECT id, name FROM io_column_mappings WHERE project_id IS NULL');
      const projCmsByName = await rawAll('SELECT id, name FROM io_column_mappings WHERE project_id = ?', [proj.id]);
      const projCmByName = new Map(projCmsByName.map(r => [r.name, r.id]));
      for (const g of globalCmsByName) {
        const projId = projCmByName.get(g.name);
        if (projId) cmIdMap.set(g.id, projId);
      }

      for (const hc of globalHcs) {
        const newCmId = cmIdMap.get(hc.column_map_id);
        if (newCmId) {
          await rawRun(
            `INSERT INTO io_hierarchy_configs (project_id, column_map_id, process_cell_col, unit_col, equipment_module_col, area_col, cm_group_rule)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [proj.id, newCmId, hc.process_cell_col, hc.unit_col, hc.equipment_module_col, hc.area_col, hc.cm_group_rule]
          );
        }
      }
    }

    // Drop the old global rows (those with project_id = NULL after migration)
    // They're now redundant since we've cloned them into every project
    await rawRun('DELETE FROM io_function_mappings WHERE config_id IN (SELECT id FROM io_function_map_configs WHERE project_id IS NULL)');
    await rawRun('DELETE FROM io_hierarchy_configs WHERE project_id IS NULL');
    await rawRun('DELETE FROM io_function_map_configs WHERE project_id IS NULL');
    await rawRun('DELETE FROM io_column_mappings WHERE project_id IS NULL');

    // Add NOT NULL constraint
    await rawRun('ALTER TABLE io_column_mappings ALTER COLUMN project_id SET NOT NULL');
    await rawRun('ALTER TABLE io_function_map_configs ALTER COLUMN project_id SET NOT NULL');
    await rawRun('ALTER TABLE io_hierarchy_configs ALTER COLUMN project_id SET NOT NULL');
  }

  // Migration: add included column to io_column_mappings
  await addColumnIfMissing('io_column_mappings', 'included', `included TEXT`);

  // Repair: assign any orphaned IO mapping config rows (project_id IS NULL) to the
  // first project. These can be left behind if the Pass-2 migration ran before the
  // ALTER TABLE ADD COLUMN statements were reordered to the top of the block.
  {
    const firstProject = await rawGet('SELECT id FROM projects ORDER BY id LIMIT 1');
    if (firstProject) {
      await rawRun('UPDATE io_function_map_configs SET project_id=? WHERE project_id IS NULL', [firstProject.id]);
      await rawRun('UPDATE io_column_mappings       SET project_id=? WHERE project_id IS NULL', [firstProject.id]);
      await rawRun('UPDATE io_hierarchy_configs     SET project_id=? WHERE project_id IS NULL', [firstProject.id]);
    }
  }

  // Repair: io_function_map_configs still carries its pre-migration global
  // `UNIQUE (name)` constraint (from before project_id existed), since the
  // CREATE TABLE IF NOT EXISTS above is a no-op on an existing table and never
  // applied the intended UNIQUE(project_id, name). Swap it for the composite
  // constraint so the same config name can exist in different projects.
  {
    const oldConstraint = await rawGet(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'io_function_map_configs'::regclass AND conname = 'io_function_map_configs_name_key'`
    );
    if (oldConstraint) {
      await rawRun('ALTER TABLE io_function_map_configs DROP CONSTRAINT io_function_map_configs_name_key');
      const compositeExists = await rawGet(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'io_function_map_configs'::regclass AND conname = 'io_function_map_configs_project_id_name_key'`
      );
      if (!compositeExists) {
        await rawRun('ALTER TABLE io_function_map_configs ADD CONSTRAINT io_function_map_configs_project_id_name_key UNIQUE (project_id, name)');
      }
    }
  }

  // Same repair for the three EPH/EM config tables — same fossil, same fix.
  for (const tbl of ['eph_em_type_mapping_configs', 'eph_em_column_mappings', 'eph_em_function_map_configs']) {
    const oldConstraint = await rawGet(
      `SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2`,
      [tbl, `${tbl}_name_key`]
    );
    if (oldConstraint) {
      await rawRun(`ALTER TABLE ${tbl} DROP CONSTRAINT ${tbl}_name_key`);
      const compositeExists = await rawGet(
        `SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2`,
        [tbl, `${tbl}_project_id_name_key`]
      );
      if (!compositeExists) {
        await rawRun(`ALTER TABLE ${tbl} ADD CONSTRAINT ${tbl}_project_id_name_key UNIQUE (project_id, name)`);
      }
    }
  }

  // ── EPH/EM Import System ──────────────────────────────────────────────────────
  const ephEmStmts = [
    `CREATE TABLE IF NOT EXISTS eph_em_type_mapping_configs (
      id          SERIAL PRIMARY KEY,
      project_id  INTEGER NOT NULL REFERENCES projects(id),
      name        TEXT NOT NULL,
      mappings    TEXT NOT NULL DEFAULT '{}',
      created_at  TIMESTAMPTZ DEFAULT NOW(),
      updated_at  TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(project_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS eph_em_column_mappings (
      id          SERIAL PRIMARY KEY,
      project_id  INTEGER NOT NULL REFERENCES projects(id),
      name        TEXT NOT NULL,
      description TEXT,
      mappings    TEXT NOT NULL DEFAULT '{}',
      created_at  TIMESTAMPTZ DEFAULT NOW(),
      updated_at  TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(project_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS eph_em_function_map_configs (
      id          SERIAL PRIMARY KEY,
      project_id  INTEGER NOT NULL REFERENCES projects(id),
      name        TEXT NOT NULL,
      description TEXT,
      created_at  TIMESTAMPTZ DEFAULT NOW(),
      updated_at  TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(project_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS eph_em_function_mappings (
      id              SERIAL PRIMARY KEY,
      config_id       INTEGER NOT NULL REFERENCES eph_em_function_map_configs(id),
      eph_em_type     TEXT NOT NULL,
      cm_type_name    TEXT NOT NULL,
      naming_template TEXT DEFAULT '{eph_em_type}',
      priority        INTEGER DEFAULT 0,
      match_mode      TEXT DEFAULT 'exact',
      match_pattern   TEXT,
      notes           TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS eph_em_imports (
      id              SERIAL PRIMARY KEY,
      project_id      INTEGER NOT NULL REFERENCES projects(id),
      file_name       TEXT NOT NULL,
      file_size_bytes INTEGER,
      sheet_name      TEXT,
      total_rows      INTEGER,
      valid_rows      INTEGER DEFAULT 0,
      invalid_rows    INTEGER DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'pending',
      imported_by     TEXT,
      imported_at     TIMESTAMPTZ DEFAULT NOW(),
      column_map_id   INTEGER REFERENCES eph_em_column_mappings(id),
      function_map_id INTEGER REFERENCES eph_em_function_map_configs(id),
      notes           TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS eph_em_import_rows (
      id               SERIAL PRIMARY KEY,
      import_id        INTEGER NOT NULL REFERENCES eph_em_imports(id),
      row_number       INTEGER NOT NULL,
      raw_data         TEXT NOT NULL,
      unit_name        TEXT,
      eph_em_types     TEXT DEFAULT '{}',
      assignment       TEXT,
      assigned_cm_types TEXT DEFAULT '{}',
      assignment_status TEXT DEFAULT 'pending',
      validation_status TEXT DEFAULT 'unchecked',
      created_at       TIMESTAMPTZ DEFAULT NOW(),
      updated_at       TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ephemfm_config ON eph_em_function_mappings(config_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ephemrows_import ON eph_em_import_rows(import_id)`,
    `CREATE INDEX IF NOT EXISTS idx_ephemrows_unit ON eph_em_import_rows(unit_name)`,
    `CREATE INDEX IF NOT EXISTS idx_ephemrows_status ON eph_em_import_rows(assignment_status)`,
    `CREATE INDEX IF NOT EXISTS idx_ephemimports_proj ON eph_em_imports(project_id)`,
  ];
  for (const s of ephEmStmts) await rawRun(s);

  // Migration: add project_id to EPH/EM mapping config tables (PASS 2 scoping)
  // Guard: only run if project_id column doesn't exist
  const ephEmCmHasProjectId = await columnExists('eph_em_column_mappings', 'project_id');
  if (!ephEmCmHasProjectId) {
    // First, add the project_id column to all EPH/EM mapping tables (nullable for now)
    await rawRun('ALTER TABLE eph_em_column_mappings ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');
    await rawRun('ALTER TABLE eph_em_type_mapping_configs ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');
    await rawRun('ALTER TABLE eph_em_function_map_configs ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');

    const projects = await rawAll('SELECT id FROM projects ORDER BY id');

    // eph_em_column_mappings: no child tables, direct clones
    const globalEcms = await rawAll('SELECT id, name, description, mappings, created_at, updated_at FROM eph_em_column_mappings WHERE project_id IS NULL');
    for (const proj of projects) {
      for (const ecm of globalEcms) {
        await rawRun(
          `INSERT INTO eph_em_column_mappings (project_id, name, description, mappings, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [proj.id, ecm.name, ecm.description, ecm.mappings, ecm.created_at, ecm.updated_at]
        );
      }
    }

    // eph_em_type_mapping_configs: no child tables, direct clones
    const globalEtms = await rawAll('SELECT id, name, mappings, created_at, updated_at FROM eph_em_type_mapping_configs WHERE project_id IS NULL');
    for (const proj of projects) {
      for (const etm of globalEtms) {
        await rawRun(
          `INSERT INTO eph_em_type_mapping_configs (project_id, name, mappings, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          [proj.id, etm.name, etm.mappings, etm.created_at, etm.updated_at]
        );
      }
    }

    // eph_em_function_map_configs + eph_em_function_mappings: must remap config_id FKs
    const globalEfmcs = await rawAll('SELECT id, name, description, created_at, updated_at FROM eph_em_function_map_configs WHERE project_id IS NULL');
    for (const proj of projects) {
      const efmcIdMap = new Map();
      for (const efmc of globalEfmcs) {
        const newEfmcRes = await rawRun(
          `INSERT INTO eph_em_function_map_configs (project_id, name, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?) RETURNING id`,
          [proj.id, efmc.name, efmc.description, efmc.created_at, efmc.updated_at]
        );
        const newEfmcId = newEfmcRes.lastInsertRowid;
        efmcIdMap.set(efmc.id, newEfmcId);

        // Clone child mappings with remapped config_id
        const mappings = await rawAll('SELECT eph_em_type, cm_type_name, naming_template, priority, match_mode, match_pattern, notes FROM eph_em_function_mappings WHERE config_id = ?', [efmc.id]);
        for (const m of mappings) {
          await rawRun(
            `INSERT INTO eph_em_function_mappings (config_id, eph_em_type, cm_type_name, naming_template, priority, match_mode, match_pattern, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [newEfmcId, m.eph_em_type, m.cm_type_name, m.naming_template, m.priority, m.match_mode, m.match_pattern, m.notes]
          );
        }
      }
    }

    // Delete global rows (those with project_id = NULL after migration)
    await rawRun('DELETE FROM eph_em_function_mappings WHERE config_id IN (SELECT id FROM eph_em_function_map_configs WHERE project_id IS NULL)');
    await rawRun('DELETE FROM eph_em_function_map_configs WHERE project_id IS NULL');
    await rawRun('DELETE FROM eph_em_type_mapping_configs WHERE project_id IS NULL');
    await rawRun('DELETE FROM eph_em_column_mappings WHERE project_id IS NULL');

    // Add NOT NULL constraint
    await rawRun('ALTER TABLE eph_em_column_mappings ALTER COLUMN project_id SET NOT NULL');
    await rawRun('ALTER TABLE eph_em_type_mapping_configs ALTER COLUMN project_id SET NOT NULL');
    await rawRun('ALTER TABLE eph_em_function_map_configs ALTER COLUMN project_id SET NOT NULL');
  }

  // Repair: assign any orphaned EPH/EM mapping config rows (project_id IS NULL) to
  // the first project, mirroring the IO repair above.
  {
    const firstProject = await rawGet('SELECT id FROM projects ORDER BY id LIMIT 1');
    if (firstProject) {
      await rawRun('UPDATE eph_em_column_mappings       SET project_id=? WHERE project_id IS NULL', [firstProject.id]);
      await rawRun('UPDATE eph_em_type_mapping_configs  SET project_id=? WHERE project_id IS NULL', [firstProject.id]);
      await rawRun('UPDATE eph_em_function_map_configs  SET project_id=? WHERE project_id IS NULL', [firstProject.id]);
    }
  }

  // Migration: add columns metadata to eph_em_imports for persistent storage
  await addColumnIfMissing('eph_em_imports', 'columns', `columns TEXT DEFAULT '[]'`);

  // Migration: add AS assignment column to eph_em_import_rows
  await addColumnIfMissing('eph_em_import_rows', 'assignment', 'assignment TEXT');

  // Migration: eph_em_import_rows moved from one-type-per-row (eph_em_type /
  // assigned_cm_type) to many-types-per-row JSON maps. CREATE TABLE IF NOT EXISTS
  // skips tables built by earlier versions, so add the new columns explicitly.
  await addColumnIfMissing('eph_em_import_rows', 'eph_em_types', `eph_em_types TEXT DEFAULT '{}'`);
  await addColumnIfMissing('eph_em_import_rows', 'assigned_cm_types', `assigned_cm_types TEXT DEFAULT '{}'`);
  // Drop the superseded singular columns and the index that referenced one of them.
  await rawRun('DROP INDEX IF EXISTS idx_ephemrows_type');
  for (const col of ['eph_em_type', 'assigned_cm_type', 'hierarchy', 'destination_folder',
                     'assigned_by', 'assigned_at', 'override_reason', 'validation_flags']) {
    await rawRun(`ALTER TABLE eph_em_import_rows DROP COLUMN IF EXISTS ${col}`);
  }

  // Indexes for project-scoped mapping config tables (PASS 2 scoping)
  await rawRun('CREATE INDEX IF NOT EXISTS idx_iocm_project ON io_column_mappings(project_id)');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_iofmc_project ON io_function_map_configs(project_id)');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_iohc_project ON io_hierarchy_configs(project_id)');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_ephemcm_project ON eph_em_column_mappings(project_id)');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_ephemtmc_project ON eph_em_type_mapping_configs(project_id)');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_ephemfmc_project ON eph_em_function_map_configs(project_id)');

  // Migrations: add instrument_tag, hierarchy, assignment columns to io_tags
  await addColumnIfMissing('io_tags', 'instrument_tag', 'instrument_tag TEXT');
  await addColumnIfMissing('io_tags', 'hierarchy', 'hierarchy TEXT');
  await addColumnIfMissing('io_tags', 'assignment', 'assignment TEXT');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_iotags_instrument ON io_tags(instrument_tag)');
  await rawRun('CREATE INDEX IF NOT EXISTS idx_iotags_hierarchy  ON io_tags(hierarchy)');

  // Migration: persist hierarchy level map on io_imports
  await addColumnIfMissing('io_imports', 'level_map', 'level_map TEXT');

  // Migration: source_column_map_id preserves the user's originally-selected column
  // map config (e.g. one with a hardware mapping), independent of column_map_id —
  // which the "Import Instances" flow overwrites with a transient instance-only
  // config. The automated workflow reads the hardware mapping from this column so
  // it survives that overwrite.
  await addColumnIfMissing('io_imports', 'source_column_map_id', 'source_column_map_id INTEGER');

  // Migration: keep the uploaded workbook so the user can switch the previewed sheet
  // at any time (reload, sidebar re-open) without re-uploading. Separate table so the
  // io_imports list queries (SELECT i.*) never drag the file bytes along.
  await rawRun(`CREATE TABLE IF NOT EXISTS io_import_files (
    import_id INTEGER PRIMARY KEY REFERENCES io_imports(id) ON DELETE CASCADE,
    file_data BYTEA NOT NULL
  )`);

  // Migration: lib_valve_commands — user-editable name→value lookup for matrix dropdowns
  await rawRun(`CREATE TABLE IF NOT EXISTS lib_valve_commands (
    id         SERIAL PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    value      INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  )`);
  // Seed defaults if table is empty
  const vcCount = (await rawGet('SELECT COUNT(*) AS n FROM lib_valve_commands')).n;
  if (Number(vcCount) === 0) {
    const defaults = [
      ['IDLE', 0], ['CLOSE', 100], ['OPEN', 101], ['CLOSEDELAY', 102], ['OPENDELAY', 103],
      ['ACTIVE', 110], ['RUN1', 111], ['RUN2', 112], ['PROGRAM', 120], ['PROGRAM1', 121],
      ['PROGRAM2', 122], ['INTERLOCK', 130], ['LOCK', 130], ['LOCAL', 139], ['OFFDELAY', 140],
      ['TRACKING', 141], ['RUN1DLY', 141], ['RUN2DLY', 142], ['PULSE', 150], ['PULSE1', 151],
      ['PULSE2', 152], ['CALCOFFSET', 160], ['RESETOFFSET', 161], ['OLC', 170], ['CLC', 171],
      ['TWOPOINT', 172], ['RESETTOTAL1_2', 180], ['RESETTOTAL1', 181], ['RESETTOTAL2', 182],
      ['HOLDTOTAL1_2', 183], ['HOLDTOTAL1', 184], ['HOLDTOTAL2', 185], ['LAST', 198], ['DEFAULT', 199],
    ];
    for (let i = 0; i < defaults.length; i++) {
      const [name, value] = defaults[i];
      await rawRun('INSERT INTO lib_valve_commands (name, value, sort_order) VALUES (?, ?, ?)', [name, value, i]);
    }
  }

  // ── HW Engineering Extension ─────────────────────────────────────────────────
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_module_templates (
    id             SERIAL PRIMARY KEY,
    order_no       TEXT NOT NULL,
    display_name   TEXT NOT NULL,
    family         TEXT NOT NULL,
    signal_type    TEXT,
    channel_count  INTEGER DEFAULT 0,
    input_bytes    INTEGER DEFAULT 0,
    output_bytes   INTEGER DEFAULT 0,
    in_addr_fmt    TEXT,
    out_addr_fmt   TEXT,
    param_template TEXT,
    version        TEXT,
    gsdml_file     TEXT,
    dap_id         TEXT,
    hw_category    TEXT,
    in_identifier  TEXT,
    out_identifier TEXT,
    default_datatype TEXT,
    UNIQUE (order_no, hw_category)
  )`);

  // Migration: add default_datatype to hw_module_templates if missing
  await addColumnIfMissing('hw_module_templates', 'default_datatype', 'default_datatype TEXT');
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwmt_order_no ON hw_module_templates(order_no)`);

  await rawRun(`CREATE TABLE IF NOT EXISTS hw_imports (
    id           SERIAL PRIMARY KEY,
    project_id   INTEGER NOT NULL REFERENCES projects(id),
    baseline_cfg TEXT,
    excel_name   TEXT,
    column_map   TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',
    imported_at  TIMESTAMPTZ DEFAULT NOW()
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwi_proj ON hw_imports(project_id)`);

  // Migration: add column_map to hw_imports if missing
  await addColumnIfMissing('hw_imports', 'column_map', 'column_map TEXT');

  await rawRun(`CREATE TABLE IF NOT EXISTS hw_signals (
    id              SERIAL PRIMARY KEY,
    hw_import_id    INTEGER NOT NULL REFERENCES hw_imports(id),
    row_number      INTEGER,
    station_address INTEGER NOT NULL,
    station_name    TEXT,
    ip_address      TEXT,
    slot            INTEGER NOT NULL,
    channel         INTEGER,
    module_order_no TEXT NOT NULL,
    module_name     TEXT,
    tag             TEXT,
    description     TEXT,
    signal_type     TEXT,
    subsystem_no    INTEGER,
    router_address  TEXT,
    as_assignment   TEXT
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hws_import ON hw_signals(hw_import_id)`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hws_import_tag ON hw_signals(hw_import_id, tag)`);

  // Migration: add subsystem_no to hw_signals if missing
  await addColumnIfMissing('hw_signals', 'subsystem_no', 'subsystem_no INTEGER');
  await addColumnIfMissing('hw_signals', 'router_address', 'router_address TEXT');
  await addColumnIfMissing('hw_signals', 'as_assignment', 'as_assignment TEXT');
  await addColumnIfMissing('hw_signals', 'approved', 'approved BOOLEAN NOT NULL DEFAULT FALSE');
  await addColumnIfMissing('hw_signals', 'pip_no', 'pip_no INTEGER');
  await addColumnIfMissing('hw_signals', 'potential_group', 'potential_group TEXT');
  // Stores the user-selected PROFIBUS PA subslot-1 profile for CFU_PA device slots (slot >= 3).
  // Valid values: 'Analog Input (AI)short' | 'Analog Input (AI)long' | 'SP (short)' | null
  await addColumnIfMissing('hw_signals', 'pa_profile', 'pa_profile TEXT');
  // Flag: true if this row was resolved by Tier 2 (Protocol+SignalType lookup), false otherwise
  await addColumnIfMissing('hw_signals', 'resolved_by_tier2', 'resolved_by_tier2 BOOLEAN NOT NULL DEFAULT FALSE');
  // Flag: true if Tier 2 lookup failed (placeholder used), needs manual resolution
  await addColumnIfMissing('hw_signals', 'unresolved', 'unresolved BOOLEAN NOT NULL DEFAULT FALSE');
  // Station MLFB: resolved from hw_hardware_resolution lookup (Tier 2 resolution)
  await addColumnIfMissing('hw_signals', 'station_mlfb', 'station_mlfb TEXT');

  // Raw Excel rows stored during parse-headers for preview/mapping without re-upload
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_excel_raw (
    id           SERIAL PRIMARY KEY,
    hw_import_id INTEGER NOT NULL REFERENCES hw_imports(id),
    row_index    INTEGER NOT NULL,
    row_json     TEXT NOT NULL
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwer_import ON hw_excel_raw(hw_import_id)`);

  // Per-subslot PA profile assignments (one row per function subslot of a CFU_PA device slot)
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_slot_subslots (
    id              SERIAL PRIMARY KEY,
    hw_import_id    INTEGER NOT NULL REFERENCES hw_imports(id),
    station_address INTEGER NOT NULL,
    slot            INTEGER NOT NULL,
    subslot_no      INTEGER NOT NULL,
    pa_profile      TEXT,
    UNIQUE(hw_import_id, station_address, slot, subslot_no)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwss_import ON hw_slot_subslots(hw_import_id)`);

  // ── Signal-to-Instance Mapping (standalone, additive) ────────────────────────
  await rawRun(`CREATE TABLE IF NOT EXISTS signal_mappings (
    id            SERIAL PRIMARY KEY,
    project_id    INTEGER NOT NULL REFERENCES projects(id),
    instance_name TEXT NOT NULL,
    block_name    TEXT NOT NULL,
    var_name      TEXT NOT NULL,
    signal_tag    TEXT NOT NULL,
    hw_signal_id  INTEGER,
    var_dtype     TEXT,
    signal_type   TEXT,
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (project_id, instance_name, block_name, var_name)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_sigmap_proj_inst
    ON signal_mappings(project_id, instance_name)`);

  // One-time migration: copy existing pa_profile values from hw_signals into hw_slot_subslots as subslot_no=1
  {
    const existing = await rawAll(
      "SELECT hw_import_id, station_address, slot, pa_profile FROM hw_signals WHERE pa_profile IS NOT NULL"
    );
    for (const r of existing) {
      await rawRun(
        `INSERT INTO hw_slot_subslots (hw_import_id, station_address, slot, subslot_no, pa_profile)
         VALUES (?, ?, ?, 1, ?) ON CONFLICT (hw_import_id, station_address, slot, subslot_no) DO NOTHING`,
        [r.hw_import_id, r.station_address, r.slot, r.pa_profile]
      );
    }
  }

  // Migration: add hw_category-related columns to hw_module_templates
  await addColumnIfMissing('hw_module_templates', 'subslot_defaults', 'subslot_defaults TEXT');
  await addColumnIfMissing('hw_module_templates', 'port_config', 'port_config TEXT');
  await addColumnIfMissing('hw_module_templates', 'in_identifier', 'in_identifier TEXT');
  await addColumnIfMissing('hw_module_templates', 'out_identifier', 'out_identifier TEXT');
  {
    const hwTplCols = await tableColumns('hw_module_templates');
    if (!hwTplCols.includes('hw_category')) {
      await rawRun('ALTER TABLE hw_module_templates ADD COLUMN hw_category TEXT');
      // Infer category for existing rows from order_no patterns.
      await rawRun(`UPDATE hw_module_templates SET hw_category = 'subslot' WHERE order_no LIKE '\\_S7H\\_HSP\\_%' ESCAPE '\\'`);
      await rawRun(`UPDATE hw_module_templates SET hw_category = 'station'
        WHERE hw_category IS NULL AND (
          order_no LIKE '6ES7 155-6%'  OR
          order_no LIKE '6ES7 193-6%'  OR
          order_no LIKE '6ES7 157-0%'  OR
          order_no LIKE '6ES7 154-8%'  OR
          order_no LIKE '6ES7 140-6%'  OR
          order_no LIKE '6ES7 153-4%'  OR
          order_no LIKE '6ES7 154-4%'  OR
          order_no LIKE '6ES7 15%-4%'  OR
          order_no LIKE '6ES7 4%'      OR
          order_no LIKE '6GK%'         OR
          order_no LIKE 'GSDML%'       OR
          order_no LIKE '7KM%'         OR
          order_no LIKE '6DL%'         OR
          order_no LIKE '6NH%'
        )`);
      await rawRun(`UPDATE hw_module_templates SET hw_category = 'station'
        WHERE hw_category IS NULL AND order_no LIKE 'V%:%'`);
      await rawRun(`UPDATE hw_module_templates SET hw_category = 'slot'
        WHERE hw_category IS NULL AND (
          order_no LIKE '6ES7 13%'  OR
          order_no LIKE '6ES7 14%'  OR
          order_no LIKE '6ES7 3%'   OR
          order_no LIKE '3RK%'      OR
          order_no LIKE 'META\\%' ESCAPE '\\'
        )`);
    }
  }

  // Note: hw_module_templates is created above with UNIQUE(order_no, hw_category)
  // directly — the SQLite version needed a table-rebuild migration to reach this
  // shape from an older UNIQUE(order_no)-only schema; not needed starting fresh
  // on Postgres.

  // Migration: add mlfb column to hw_module_templates (module type ID from CFG MLFB field)
  {
    const hwTplMlfbCols = await tableColumns('hw_module_templates');
    if (!hwTplMlfbCols.includes('mlfb')) {
      await rawRun('ALTER TABLE hw_module_templates ADD COLUMN mlfb TEXT');
      console.log('[DB] Migration: Added mlfb column to hw_module_templates');
    }
  }

  // Migration: add channel_groups (mixed-datatype channel layout) to hw_module_templates.
  // Purely additive — legacy channel_count/input_bytes/output_bytes/in_identifier/
  // out_identifier columns are NEVER dropped; they remain as auto-synced totals kept
  // in lockstep with channel_groups by the write paths (hwConfig.js), since
  // hwAddressEngine.js's address allocator still reads them directly.
  await addColumnIfMissing('hw_module_templates', 'channel_groups', 'channel_groups JSONB');
  {
    // Lazy require: services/channelGroups.js depends on hwAddressEngine.js, neither
    // of which depends on db.js, so this is safe — kept lazy just to match this
    // file's existing pattern of not requiring services at module load time.
    const { splitLegacyChannelCount } = require('./services/channelGroups');
    const rows = await rawAll(
      `SELECT id, channel_count, input_bytes, output_bytes, in_identifier, out_identifier
       FROM hw_module_templates WHERE channel_groups IS NULL`
    );
    for (const r of rows) {
      // A module with bytes on only one side gets its full channel_count there. A
      // true MIXED module (bytes on both sides) historically stored channel_count as
      // the COMBINED total across both directions, split by cfgGenerator.js's own
      // bytesPerCh ratio — reuse that exact formula so the single-group migration
      // reproduces the same per-direction counts, instead of double-counting by
      // duplicating the combined total onto both sides.
      const { inputChannels, outputChannels } = splitLegacyChannelCount(r.channel_count, r.input_bytes, r.output_bytes);
      const groups = {
        input: r.input_bytes > 0 ? [{
          startByte: 1, channels: inputChannels, datatype: 'Mixed',
          identifier: r.in_identifier || null, bytes: r.input_bytes,
        }] : [],
        output: r.output_bytes > 0 ? [{
          startByte: 1, channels: outputChannels, datatype: 'Mixed',
          identifier: r.out_identifier || null, bytes: r.output_bytes,
        }] : [],
      };
      await rawRun('UPDATE hw_module_templates SET channel_groups = ? WHERE id = ?', [JSON.stringify(groups), r.id]);
    }
    if (rows.length > 0) console.log(`[DB] Migration: Backfilled channel_groups for ${rows.length} hw_module_templates row(s)`);
  }

  // Migration: add device_name to hw_imports (PROFINET device name for the station head)
  await addColumnIfMissing('hw_imports', 'baseline_info', 'baseline_info TEXT');

  await rawRun(`CREATE TABLE IF NOT EXISTS hw_generated_cfgs (
    id           SERIAL PRIMARY KEY,
    hw_import_id INTEGER NOT NULL REFERENCES hw_imports(id),
    cfg_text     TEXT NOT NULL,
    stats        TEXT,
    generated_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwcfg_import ON hw_generated_cfgs(hw_import_id)`);

  // ── HW Controller & Fieldbus ─────────────────────────
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_controllers (
    id                     SERIAL PRIMARY KEY,
    project_id             INTEGER NOT NULL REFERENCES projects(id),
    T16_Controller_TagName TEXT,
    T16_Station_Type       TEXT,
    T24_Program_Container  TEXT,
    INT_Controller_No      INTEGER,
    T8_Version             TEXT,
    T15_IP_Address         TEXT,
    T50_Rack_Order_No      TEXT,
    T50_Rack_Name          TEXT,
    T50_PS_Order_No        TEXT,
    T50_PS_Name            TEXT,
    YN_Redundant           BOOLEAN DEFAULT FALSE,
    YN_Slave               BOOLEAN DEFAULT FALSE,
    MEM_Doc_Change         TEXT,
    user_project           TEXT,
    created_at             TIMESTAMPTZ DEFAULT NOW(),
    updated_at             TIMESTAMPTZ DEFAULT NOW()
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwctrl_proj ON hw_controllers(project_id)`);

  await rawRun(`CREATE TABLE IF NOT EXISTS hw_fieldbuses (
    id                  SERIAL PRIMARY KEY,
    hw_controller_id    INTEGER NOT NULL REFERENCES hw_controllers(id),
    INT_DP_Subsystem    INTEGER,
    INT_Bus_DP_Address  INTEGER,
    T50_Fieldbus_Name   TEXT,
    LINT_T_Driver       TEXT,
    T15_IP_Address      TEXT,
    created_at          TIMESTAMPTZ DEFAULT NOW(),
    updated_at          TIMESTAMPTZ DEFAULT NOW()
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwfb_ctrl ON hw_fieldbuses(hw_controller_id)`);

  // Migration: distinguish PROFINET IO subsystems from PROFIBUS DP master
  // subsystems, now that both are extracted from a baseline CFG into the same
  // table. Default 'PROFINET' preserves the meaning of every pre-existing row.
  await addColumnIfMissing('hw_fieldbuses', 'protocol', `protocol TEXT NOT NULL DEFAULT 'PROFINET'`);

  // Migration: hw_imports.hw_controller_id and its uniqueness constraints were
  // previously applied only to the live database via one-off scripts
  // (backend/fix-neon-indexes.js), never declared here — a fresh database
  // setup would silently diverge and be missing per-controller import scoping
  // entirely. Declared here now, after hw_controllers exists so the FK resolves.
  await addColumnIfMissing('hw_imports', 'hw_controller_id', 'hw_controller_id INTEGER REFERENCES hw_controllers(id)');
  await rawRun(`CREATE UNIQUE INDEX IF NOT EXISTS uq_hwi_proj_ctrl
    ON hw_imports(project_id, hw_controller_id) WHERE (hw_controller_id IS NOT NULL)`);
  await rawRun(`CREATE UNIQUE INDEX IF NOT EXISTS uq_hwctrl_proj_name
    ON hw_controllers(project_id, T16_Controller_TagName) WHERE (T16_Controller_TagName IS NOT NULL)`);

  // Seed common module templates. Idempotent via ON CONFLICT DO NOTHING: order_no+hw_category
  // is UNIQUE, so a row already present is left untouched.
  {
    const hwTemplates = [
      ['6ES7 131-6BH01-0BA0', 'ET200SP DI 16×24VDC', 'ET200SP', 'DI', 16, 2, 0,
        '{{addr}}, 0, 2, 0, 0, 16', null, null, null, null, null, 'slot'],
      ['6ES7 132-6BH01-0BA0', 'ET200SP DO 16×24VDC', 'ET200SP', 'DO', 16, 0, 2,
        null, '{{addr}}, 0, 2, 0, 0, 16', null, null, null, null, 'slot'],
      ['6ES7 134-6HD01-0BA1', 'ET200SP AI 4×U/I/RTD', 'ET200SP', 'AI', 4, 8, 0,
        '{{addr}}, 0, 8, 0, 0, 32', null, null, 'V2.0', null, null, 'slot'],
      ['6ES7 135-6HD00-0BA1', 'ET200SP AO 4×U/I', 'ET200SP', 'AO', 4, 0, 8,
        null, '{{addr}}, 0, 8, 0, 0, 32', null, null, null, null, 'slot'],
      ['6ES7 155-6AU01-0CN0', 'ET200SP IM 155-6 PN HF', 'ET200SP', 'INFRA', 0, 0, 0,
        null, null, null, 'V4.2', null, null, 'station'],
      ['META\\PA139700.GSD\\Transmitter 1 AI (Phy MBP)', 'CFU-PA AI Transmitter', 'CFU_PA', 'PA', 1, 5, 0,
        '{{addr}}, 0, 5, 0, 8, 0', null, null, null, null, null, 'slot'],
      ['_S7H_HSP_CFU_PA_V1_2_DI8_DQ8_CT', 'CFU-PA DIQ8 DC24V/0.5A', 'CFU_PA', 'MIXED', 8, 1, 1,
        '{{addr}}, 0, 1, 0, 1, 0', '{{addr}}, 0, 1, 0, 1, 0', null, null, null, null, 'subslot'],
      ['GSDML-V2.4-Siemens-002A-SCALANCE_XC200-20210310.xml', 'SCALANCE XC208', 'SCALANCE', 'INFRA', 8, 0, 0,
        null, null, null, 'V4.3', 'GSDML-V2.4-Siemens-002A-SCALANCE_XC200-20210310.xml', '4F', 'station'],
      ['GSDML-V2.4-Siemens-002A-SCALANCE_XB200-20201026.xml', 'SCALANCE XB208', 'SCALANCE', 'INFRA', 8, 0, 0,
        null, null, null, 'V4.3', 'GSDML-V2.4-Siemens-002A-SCALANCE_XB200-20201026.xml', '71', 'station'],
      ['GSDML-V2.25-Siemens-HMI_PP-20110915.xml', 'Siemens KP8 Panel', 'HMI', 'MIXED', 0, 2, 4,
        '{{addr}}, 0, 2, 3, 0, 0', '{{addr}}, 0, 4, 3, 0, 0', null, null,
        'GSDML-V2.25-Siemens-HMI_PP-20110915.xml', '1', 'station'],
      ['GSDML-V2.3-MT-IND570-PIR-20150930.XML', 'Mettler Toledo IND570', 'GSDML', 'MIXED', 0, 8, 8,
        '{{addr}}, 0, 8, 3, 0, 0', '{{addr}}, 0, 8, 3, 0, 0', null, null,
        'GSDML-V2.3-MT-IND570-PIR-20150930.XML', null, 'station'],
      ['6ES7 410-5HX08-0AB0', 'CPU 410-5H', 'S7400', 'INFRA', 0, 0, 0, null, null, null, 'V8.2.3', null, null, 'station'],
      ['6GK7 443-1EX30-0XE1', 'CP 443-1 EX30', 'S7400', 'INFRA', 0, 0, 0, null, null, null, 'V3.0', null, null, 'station'],
      ['6ES7 135-6TD00-0CA1', 'ET200SP AQ4×I HART', 'ET200SP', 'AO', 4, 0, 8,
        null, '{{addr}}, 0, 8, 0, 2, 0', `  POTENTIAL_GROUP, "NEW_GROUP"`, null, null, null, 'slot'],
      ['6ES7 134-6HD00-0BA1', 'ET200SP AI4×U/I ST', 'ET200SP', 'AI', 4, 8, 0,
        '{{addr}}, 0, 8, 0, 0, 32', null, null, null, null, null, 'slot'],
      ['V1_1:6ES7 193-6PA00-0AA0', 'ET200SP Server Module V1.1', 'ET200SP', 'INFRA', 0, 0, 0,
        null, null, null, 'V1.1', null, null, 'station'],
      ['6ES7 155-6AU00-0CN0', 'ET200SP IM 155-6 PN HF V4.2', 'ET200SP', 'INFRA', 0, 0, 0,
        null, null, null, 'V4.2', null, null, 'station'],
      ['6ES7 155-6AU00-0CN0', 'ET200SP IM 155-6 PN HF V4.2 (Slot 0)', 'ET200SP', 'INFRA', 0, 0, 0,
        null, null, null, 'V4.2', null, null, 'slot'],
      ['V_2_0_PA:6ES7 655-5PX11-0XX0', 'CFU-PA IM V2.0', 'CFU_PA', 'INFRA', 0, 0, 0,
        null, null, null, 'V2.0', null, null, 'station'],
      ['V_2_0_PA_ETER:6ES7 655-5PX11-0XX0', 'CFU-PA Ethernet Head (Slot 0)', 'CFU_PA', 'INFRA', 0, 0, 0,
        null, null, null, 'V2.0', null, null, 'subslot'],
      ['_S7H_HSP_CFU_PA_V2_0_DI8_DQ8_CT', 'CFU-PA DIQ8 DC24V/0.5A', 'CFU_PA', 'MIXED', 16, 1, 1,
        '{{addr}}, 0, 1, 0, 1, 0', '{{addr}}, 0, 1, 0, 1, 0',
        null, null, null, null, 'slot'],
      ['_S7H_HSP_CFU_PA_V2_0_PA_MASTER_CT', 'CFU-PA PA Master (Slot 2)', 'CFU_PA', 'PA', 0, 4, 2,
        '{{addr}}, 0, 4, 0, 0, 0', '{{addr}}, 0, 2, 0, 0, 0', null, null, null, null, 'slot'],
    ];

    const insSql = `INSERT INTO hw_module_templates
       (order_no, display_name, family, signal_type, channel_count, input_bytes, output_bytes,
        in_addr_fmt, out_addr_fmt, param_template, version, gsdml_file, dap_id, hw_category)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (order_no, hw_category) DO NOTHING`;
    for (const t of hwTemplates) await rawRun(insSql, t);
  }

  // Migration: correct templates whose seeded PARAMETER/version blocks did not
  // match PCS7's own export (caused HW import errors). Idempotent.
  const fixTpl = (orderNo, param, version) =>
    rawRun('UPDATE hw_module_templates SET param_template = ?, version = ? WHERE order_no = ?',
      [param, version, orderNo]);
  await fixTpl('6ES7 131-6BH01-0BA0', null, null);
  await fixTpl('6ES7 132-6BH01-0BA0', null, null);
  await fixTpl('6ES7 134-6HD00-0BA1', null, null);
  await fixTpl('6ES7 135-6TD00-0CA1', '  POTENTIAL_GROUP, "NEW_GROUP"', null);

  // Migration: DIQ8 channel_count was seeded as 8 (DI only) — must be 16 (8 DI + 8 DO)
  {
    const diq8 = await rawGet("SELECT channel_count FROM hw_module_templates WHERE order_no='_S7H_HSP_CFU_PA_V2_0_DI8_DQ8_CT'");
    if (diq8 && diq8.channel_count !== 16) {
      await rawRun("UPDATE hw_module_templates SET channel_count=16 WHERE order_no='_S7H_HSP_CFU_PA_V2_0_DI8_DQ8_CT'");
    }
  }

  // Migration: PA Master must use signal_type='PA', input_bytes=4, output_bytes=2
  {
    const paMaster = await rawGet("SELECT signal_type, input_bytes, output_bytes FROM hw_module_templates WHERE order_no='_S7H_HSP_CFU_PA_V2_0_PA_MASTER_CT'");
    if (paMaster && (paMaster.signal_type !== 'PA' || paMaster.input_bytes !== 4 || paMaster.output_bytes !== 2)) {
      await rawRun(`UPDATE hw_module_templates SET signal_type='PA', input_bytes=4, output_bytes=2,
        in_addr_fmt='{{addr}}, 0, 4, 0, 0, 0', out_addr_fmt='{{addr}}, 0, 2, 0, 0, 0'
        WHERE order_no='_S7H_HSP_CFU_PA_V2_0_PA_MASTER_CT'`);
    }
  }

  // Backfill per-card SYMBOL identifiers from signal_type defaults for any row that
  // hasn't got an explicit value yet. Idempotent: only NULLs are touched.
  {
    const { defaultIdentifiers } = require('./services/hwAddressEngine');
    const rows = await rawAll(
      `SELECT id, signal_type FROM hw_module_templates
       WHERE in_identifier IS NULL OR out_identifier IS NULL`
    );
    for (const r of rows) {
      const def = defaultIdentifiers(r.signal_type);
      await rawRun(
        `UPDATE hw_module_templates
         SET in_identifier  = COALESCE(in_identifier, ?),
             out_identifier = COALESCE(out_identifier, ?)
         WHERE id = ?`,
        [def.in, def.out, r.id]
      );
    }
  }

  // ── Signal types (user-extensible list) ─────────────────────────────────────
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_signal_types (
    id         SERIAL PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 999
  )`);
  const builtinTypes = [
    ['DI', 1], ['DO', 2], ['AI', 3], ['AO', 4],
    ['PA', 5], ['INFRA', 6], ['MIXED', 7],
    ['CFU_STATION', 8],
  ];
  for (const [name, sort_order] of builtinTypes) {
    await rawRun(`INSERT INTO hw_signal_types (name, sort_order) VALUES (?, ?) ON CONFLICT (name) DO NOTHING`, [name, sort_order]);
  }
  {
    const existing = await rawAll(`SELECT DISTINCT signal_type FROM hw_module_templates WHERE signal_type IS NOT NULL`);
    for (const row of existing) {
      await rawRun(`INSERT INTO hw_signal_types (name) VALUES (?) ON CONFLICT (name) DO NOTHING`, [row.signal_type]);
    }
  }

  // ── Tier 2 Hardware Resolution (Protocol + SignalType → Card MLFB + Station MLFB) ──
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_hardware_resolution (
    id             SERIAL PRIMARY KEY,
    protocol       TEXT NOT NULL,
    signal_type    TEXT NOT NULL,
    card_mlfb      TEXT NOT NULL,
    station_mlfb   TEXT NOT NULL,
    description    TEXT,
    created_at     TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(protocol, signal_type)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwres_proto_sig ON hw_hardware_resolution(protocol, signal_type)`);

  await addColumnIfMissing('hw_hardware_resolution', 'station_mlfb', `station_mlfb TEXT NOT NULL DEFAULT ''`);

  const hwResCount = (await rawGet('SELECT COUNT(*) AS n FROM hw_hardware_resolution')).n;
  if (Number(hwResCount) === 0) {
    const resolutions = [
      ['SoftIO', 'DI', 'GSDML-V2.35-Festo-CPX-AP-I-20240606.xml|Module_8199', '6ES7 155-6AU00-0CN0', 'Festo CPX SoftIO DI Module'],
      ['STD', 'DI', '6ES7 131-6BH01-0BA0', '6ES7 155-6AU00-0CN0', 'ET200SP DI 16x24VDC'],
      ['STD', 'DO', '6ES7 132-6BH01-0BA0', '6ES7 155-6AU00-0CN0', 'ET200SP DO 16x24VDC'],
      ['STD', 'AI', '6ES7 134-6HD01-0BA1', '6ES7 155-6AU00-0CN0', 'ET200SP AI 4xU/I/RTD'],
      ['STD', 'AO', '6ES7 135-6HD00-0BA1', '6ES7 155-6AU00-0CN0', 'ET200SP AO 4xU/I'],
      ['PF', 'DO', 'GSDML-V2.35-Festo-CPX-AP-I-20240606.xml|Module_8505', '6ES7 155-6AU00-0CN0', 'Festo CPX PF DO Module'],
    ];
    for (const [protocol, signalType, cardMlfb, stationMlfb, desc] of resolutions) {
      await rawRun(
        'INSERT INTO hw_hardware_resolution (protocol, signal_type, card_mlfb, station_mlfb, description) VALUES (?,?,?,?,?)',
        [protocol, signalType, cardMlfb, stationMlfb, desc]
      );
    }
  }

  // ── Station Auto-Slot Configuration ────────────────────────────────────────────
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_station_auto_slots (
    id                    SERIAL PRIMARY KEY,
    order_no              TEXT NOT NULL UNIQUE,
    auto_slots_config     TEXT NOT NULL,
    created_at            TIMESTAMPTZ DEFAULT NOW(),
    updated_at            TIMESTAMPTZ DEFAULT NOW()
  )`);

  // Migration: Add order_no column if it doesn't exist (for databases with old 'family' column)
  {
    const hsasCols = await tableColumns('hw_station_auto_slots');
    if (!hsasCols.includes('order_no') && hsasCols.includes('family')) {
      await rawRun('ALTER TABLE hw_station_auto_slots RENAME COLUMN family TO order_no');
      console.log('[DB] Migrated hw_station_auto_slots: family → order_no');
    }
  }

  // Seed auto-slot configurations from the existing hardcoded logic
  const autoSlotConfigCount = (await rawGet('SELECT COUNT(*) AS n FROM hw_station_auto_slots')).n;
  if (Number(autoSlotConfigCount) === 0) {
    const autoSlotConfigs = [
      {
        order_no: '6ES7 155-6AU00-0CN0',
        config: {
          slots: [
            {
              slot: 0,
              type: 'interface',
              order_no: '6ES7 155-6AU00-0CN0',
              version: 'V4.2',
              label: 'IM155-6PN-HF-V4.2',
              subslots: [
                { subslot: 1, type: 'subslot', order_no: '_S7H_HSP_155_6AU00_0CN0_V4_2_IFACE_CT', label: 'PN-IO' },
                { subslot: 2, type: 'port', port_label: 'Port 1 RJ45', order_no: 'DEFAULT:6ES7 193-6AR00-0AA0' },
                { subslot: 3, type: 'port', port_label: 'Port 2 RJ45', order_no: 'DEFAULT:6ES7 193-6AR00-0AA0' }
              ]
            }
          ],
          rules: {
            server_module_enabled: true
          }
        }
      },
      {
        order_no: 'V_2_0_PA_ETER:6ES7 655-5PX11-0XX0',
        config: {
          slots: [
            {
              slot: 0,
              type: 'interface',
              order_no: 'V_2_0_PA_ETER:6ES7 655-5PX11-0XX0',
              subslots: [
                { subslot: 1, type: 'subslot', order_no: '_S7H_HSP_CFU_PA_V2_0_IFACE_CT', label: 'PN-IO' },
                { subslot: 2, type: 'port', port_label: 'Port 1 RJ45', order_no: 'V_2_0_PORT_1:6DL1 193-6AR00-0AA0' },
                { subslot: 3, type: 'port', port_label: 'Port 2 RJ45', order_no: 'V_2_0_PORT_2:6DL1 193-6AR00-0AA0' }
              ]
            },
            {
              slot: 2,
              type: 'pa_master',
              subslots: [
                { subslot: 1, type: 'pa_master_param' },
                { subslot: 2, type: 'pa_master_status' }
              ]
            }
          ],
          rules: {
            server_module_enabled: false
          }
        }
      }
    ];

    for (const item of autoSlotConfigs) {
      await rawRun(
        'INSERT INTO hw_station_auto_slots (order_no, auto_slots_config) VALUES (?, ?)',
        [item.order_no, JSON.stringify(item.config)]
      );
    }
  }

  // ── Migration: Convert port_label to label for interface subslots ────────────────
  try {
    const autoSlotRows = await rawAll('SELECT id, auto_slots_config FROM hw_station_auto_slots');
    let migratedCount = 0;
    for (const row of autoSlotRows) {
      const config = JSON.parse(row.auto_slots_config);
      let updated = false;

      if (config.slots) {
        for (const slot of config.slots) {
          if (slot.subslots) {
            for (const subslot of slot.subslots) {
              if ((subslot.type === 'iface' || subslot.type === 'subslot') && !subslot.label) {
                subslot.label = subslot.port_label || 'PN-IO';
                delete subslot.port_label;
                updated = true;
              }
            }
          }
        }
      }

      if (updated) {
        await rawRun('UPDATE hw_station_auto_slots SET auto_slots_config = ? WHERE id = ?', [JSON.stringify(config), row.id]);
        migratedCount++;
      }
    }
    if (migratedCount > 0) {
      console.log(`[DB] Migrated ${migratedCount} auto-slot config(s) to use label field`);
    }
  } catch (e) {
    console.log(`[DB] Auto-slot config migration skipped or failed:`, e.message);
  }

  // ── Slot ↔ Subslot compatibility (M2M) ───────────────────────────────────────
  // Note: slot_order_no/subslot_order_no intentionally have no FK to
  // hw_module_templates.order_no — that column is not unique on its own
  // (unique key is (order_no, hw_category)), and the original SQLite schema
  // never actually enforced this reference either.
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_slot_subslot_compat (
    id              SERIAL PRIMARY KEY,
    slot_order_no   TEXT NOT NULL,
    subslot_order_no TEXT NOT NULL,
    is_default      BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE(slot_order_no, subslot_order_no)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_compat_slot    ON hw_slot_subslot_compat(slot_order_no)`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_compat_subslot ON hw_slot_subslot_compat(subslot_order_no)`);

  // ── Generic hardware default-tree model (station→slot→subslot, family-free) ──
  // Replaces hw_station_auto_slots' one-JSON-blob-per-station with real rows that
  // recurse to any depth: parent_order_no is a station head order_no for slot rows,
  // or a slot's/subslot's own order_no for subslot rows. No family/type vocabulary.
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_default_children (
    id              SERIAL PRIMARY KEY,
    parent_order_no TEXT NOT NULL,
    position        INTEGER NOT NULL,
    position_kind   TEXT NOT NULL CHECK (position_kind IN ('slot','subslot')),
    child_order_no  TEXT NOT NULL,
    hw_category     TEXT,
    is_autocreated  BOOLEAN NOT NULL DEFAULT FALSE,
    label           TEXT,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    UNIQUE(parent_order_no, position_kind, position)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwdc_parent ON hw_default_children(parent_order_no)`);

  // Parent-scoped body override — only needed when the same child order_no renders
  // different body bytes under different parents (e.g. a PA "Analog Input (AI)"
  // profile whose SLAVE_CFG_DATA differs by parent GSD device).
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_node_body_overrides (
    id              SERIAL PRIMARY KEY,
    parent_order_no TEXT NOT NULL,
    order_no        TEXT NOT NULL,
    hw_category     TEXT NOT NULL,
    body_template   TEXT NOT NULL,
    UNIQUE(parent_order_no, order_no, hw_category)
  )`);

  // hw_module_templates: fixed/removable + generic captured body text
  await addColumnIfMissing('hw_module_templates', 'is_autocreated', 'is_autocreated BOOLEAN NOT NULL DEFAULT FALSE');
  await addColumnIfMissing('hw_module_templates', 'is_removable', 'is_removable BOOLEAN NOT NULL DEFAULT TRUE');
  await addColumnIfMissing('hw_module_templates', 'body_template', 'body_template TEXT');

  // hw_slot_subslots: generalize into a per-node instance table. subslot_no IS NULL
  // represents the slot's own identity/pip (needed for nodes with no owning hw_signals
  // row, e.g. an interface or PA master). child_order_no replaces pa_profile's role
  // (pa_profile already stored the plugged-in order_no for every family, not just PA).
  await addColumnIfMissing('hw_slot_subslots', 'child_order_no', 'child_order_no TEXT');
  await addColumnIfMissing('hw_slot_subslots', 'hw_category', 'hw_category TEXT');
  await addColumnIfMissing('hw_slot_subslots', 'label', 'label TEXT');
  await addColumnIfMissing('hw_slot_subslots', 'pip_no', 'pip_no INTEGER');
  // The subslot's own process-image address (1st field of its ADDRESS line) —
  // real per-instance data needed when several subslots on the same slot share
  // one catalogue order_no (and thus one static body_template) but each still
  // occupies a distinct process-image byte.
  await addColumnIfMissing('hw_slot_subslots', 'local_address', 'local_address INTEGER');
  await rawRun(`UPDATE hw_slot_subslots SET child_order_no = pa_profile WHERE child_order_no IS NULL AND pa_profile IS NOT NULL`);
  {
    const ssCols = await tableColumns('hw_slot_subslots');
    if (ssCols.includes('subslot_no')) {
      try { await rawRun(`ALTER TABLE hw_slot_subslots ALTER COLUMN subslot_no DROP NOT NULL`); } catch (e) { /* already nullable */ }
    }
  }
  await rawRun(`CREATE UNIQUE INDEX IF NOT EXISTS idx_hwss_node_null
    ON hw_slot_subslots(hw_import_id, station_address, slot) WHERE subslot_no IS NULL`);

  // hw_signals: per-signal subslot dimension (full Excel/Symbol-Table scope)
  await addColumnIfMissing('hw_signals', 'subslot_no', 'subslot_no INTEGER');

  // Sync hw_station_auto_slots' JSON blobs into hw_default_children rows. The live
  // table is left fully intact — still read/written by name in the existing
  // station-auto-slots routes — so this stays additive/no behavior-change; the
  // rename/retirement to `_legacy` happens in Phase 4 once those routes are
  // repointed at hw_default_children.
  // Both seed blobs (ET200SP interface, CFU interface+PA-master) contain only the
  // always-present fixed structure, so every synced row is_autocreated = true;
  // user-added removable defaults (e.g. CFU slot 1 DIQ8) were never in the blob and
  // are (re)captured going forward via the CFG-capture path, not this sync.
  // Runs as an upsert (not a one-time INSERT ... DO NOTHING) so hw_default_children
  // stays a live-synced derived cache of the JSON blob — still the source of truth
  // until Phase 4 — instead of a stale snapshot of whatever the blob looked like
  // the first time this ran.
  {
    const hasOld = (await rawAll(
      `SELECT table_name FROM information_schema.tables WHERE table_name = 'hw_station_auto_slots'`
    )).length > 0;
    if (hasOld) {
      const blobs = await rawAll('SELECT order_no, auto_slots_config FROM hw_station_auto_slots');
      let skippedNoOrderNo = 0;
      for (const row of blobs) {
        let config;
        try { config = JSON.parse(row.auto_slots_config); } catch { continue; }
        const slots = Array.isArray(config.slots) ? config.slots : [];
        for (const slot of slots) {
          const slotOrderNo = slot.order_no || `${row.order_no}::slot${slot.slot}`;
          await rawRun(
            `INSERT INTO hw_default_children
               (parent_order_no, position, position_kind, child_order_no, hw_category, is_autocreated, label, sort_order)
             VALUES (?, ?, 'slot', ?, 'slot', TRUE, ?, ?)
             ON CONFLICT (parent_order_no, position_kind, position) DO UPDATE SET
               child_order_no = EXCLUDED.child_order_no,
               label          = EXCLUDED.label,
               sort_order     = EXCLUDED.sort_order`,
            [row.order_no, slot.slot, slotOrderNo, slot.label || null, slot.slot]
          );
          const subslots = Array.isArray(slot.subslots) ? slot.subslots : [];
          for (const ss of subslots) {
            if (!ss.order_no) { skippedNoOrderNo++; continue; }
            await rawRun(
              `INSERT INTO hw_default_children
                 (parent_order_no, position, position_kind, child_order_no, hw_category, is_autocreated, label, sort_order)
               VALUES (?, ?, 'subslot', ?, 'subslot', TRUE, ?, ?)
               ON CONFLICT (parent_order_no, position_kind, position) DO UPDATE SET
                 child_order_no = EXCLUDED.child_order_no,
                 label          = EXCLUDED.label,
                 sort_order     = EXCLUDED.sort_order`,
              [slotOrderNo, ss.subslot, ss.order_no, ss.label || ss.port_label || null, ss.subslot]
            );
          }
        }
      }
      console.log(`[DB] Synced ${blobs.length} auto-slot config(s) into hw_default_children` +
        (skippedNoOrderNo ? ` (${skippedNoOrderNo} subslot(s) had no order_no — needs CFG-capture, e.g. CFU PA-master subslots)` : ''));
    }
  }

  // ── MRP Configuration Module ─────────────────────────────────────────────────
  await rawRun(`CREATE TABLE IF NOT EXISTS mrp_configs (
    id              SERIAL PRIMARY KEY,
    hw_import_id    INTEGER NOT NULL REFERENCES hw_imports(id),
    domain_name     TEXT NOT NULL DEFAULT 'mrpdomain-1',
    fieldbus_no     INTEGER NOT NULL,
    station_name    TEXT NOT NULL,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_mrpcfg_import ON mrp_configs(hw_import_id)`);

  await rawRun(`CREATE TABLE IF NOT EXISTS mrp_device_roles (
    id            SERIAL PRIMARY KEY,
    mrp_config_id INTEGER NOT NULL REFERENCES mrp_configs(id) ON DELETE CASCADE,
    device_alias  TEXT NOT NULL,
    io_address    INTEGER,
    subsystem_no  INTEGER,
    mrp_role      INTEGER NOT NULL DEFAULT 0,
    mrp_instances INTEGER NOT NULL DEFAULT 0
  )`);
  await addColumnIfMissing('mrp_device_roles', 'io_address', 'io_address INTEGER');
  await addColumnIfMissing('mrp_device_roles', 'subsystem_no', 'subsystem_no INTEGER');
  await addColumnIfMissing('mrp_device_roles', 'ring_port_1', 'ring_port_1 INTEGER');
  await addColumnIfMissing('mrp_device_roles', 'ring_port_2', 'ring_port_2 INTEGER');
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_mrpdr_cfg ON mrp_device_roles(mrp_config_id)`);

  await rawRun(`CREATE TABLE IF NOT EXISTS mrp_port_links (
    id                   SERIAL PRIMARY KEY,
    mrp_config_id        INTEGER NOT NULL REFERENCES mrp_configs(id) ON DELETE CASCADE,
    from_device          TEXT NOT NULL,
    from_iface_subslot   INTEGER NOT NULL,
    from_port_subslot    INTEGER NOT NULL,
    to_device            TEXT NOT NULL,
    to_iface_subslot     INTEGER NOT NULL,
    to_port_subslot      INTEGER NOT NULL
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_mrppl_cfg ON mrp_port_links(mrp_config_id)`);

  // ── IO Connection Rules & Instance IOs ──────────────────────────────────────
  await rawRun(`CREATE TABLE IF NOT EXISTS lib_io_connections (
    id           SERIAL PRIMARY KEY,
    cm_type_id   INTEGER NOT NULL REFERENCES lib_cm_types(id) ON DELETE CASCADE,
    block_name   TEXT NOT NULL,
    var_name     TEXT NOT NULL,
    suffix       TEXT NOT NULL DEFAULT '',
    prefix       TEXT NOT NULL DEFAULT '',
    signal_type  TEXT NOT NULL DEFAULT 'DI',
    required     BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order   INTEGER NOT NULL DEFAULT 0
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_lioc_cmtype ON lib_io_connections(cm_type_id)`);

  await rawRun(`CREATE TABLE IF NOT EXISTS instance_ios (
    id               SERIAL PRIMARY KEY,
    project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    instance_name    TEXT NOT NULL,
    io_connection_id INTEGER REFERENCES lib_io_connections(id),
    block_name       TEXT NOT NULL,
    var_name         TEXT NOT NULL,
    signal_name      TEXT NOT NULL,
    signal_type      TEXT,
    required         BOOLEAN NOT NULL DEFAULT TRUE,
    status           TEXT NOT NULL DEFAULT 'dummy' CHECK(status IN ('dummy','real')),
    hw_signal_id     INTEGER REFERENCES hw_signals(id),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(project_id, instance_name, block_name, var_name)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_iios_proj_inst ON instance_ios(project_id, instance_name)`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_iios_signal    ON instance_ios(signal_name)`);

  await rawRun(`CREATE TABLE IF NOT EXISTS instance_derived_values (
    id             SERIAL PRIMARY KEY,
    project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    instance_name  TEXT NOT NULL,
    to_var_name    TEXT NOT NULL,
    block_name     TEXT,
    symbol_name    TEXT NOT NULL,
    column_name    TEXT NOT NULL,
    value          TEXT,
    status         TEXT NOT NULL DEFAULT 'unresolved' CHECK(status IN ('resolved','unresolved')),
    io_tag_id      INTEGER,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(project_id, instance_name, to_var_name)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_idv_proj_inst ON instance_derived_values(project_id, instance_name)`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_iios_hwsig     ON instance_ios(hw_signal_id)`);

  // Per-instance matrix override — lets a single matrix CM instance carry edited
  // valve-state values distinct from its composite type's defaults, gated by one
  // `enabled` flag for the whole matrix. `cells` is JSON keyed by mode_nr →
  // { colName: intValue }; only overridden cells are stored (missing → composite
  // default → 0). Consumed by the Parameters modal and XML export.
  await rawRun(`CREATE TABLE IF NOT EXISTS instance_matrix_overrides (
    id            SERIAL PRIMARY KEY,
    project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    instance_name TEXT NOT NULL,
    enabled       BOOLEAN NOT NULL DEFAULT FALSE,
    cells         TEXT NOT NULL DEFAULT '{}',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(project_id, instance_name)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_imo_proj_inst ON instance_matrix_overrides(project_id, instance_name)`);

  // Migration: manual override for a derived Value connection — takes priority over
  // the auto-resolved IO-list value everywhere it's consumed (modal display,
  // getDerivedValues, and XML export). NULL means "no override, use resolved value".
  await addColumnIfMissing('instance_derived_values', 'override_value', 'override_value TEXT');

  await addColumnIfMissing('instance_ios', 'signal_type', 'signal_type TEXT');
  await addColumnIfMissing('instance_ios', 'required', 'required BOOLEAN NOT NULL DEFAULT TRUE');
  await addColumnIfMissing('instance_ios', 'cascade_status', `cascade_status TEXT CHECK(cascade_status IN ('cascaded_from_parent'))`);

  // Migration: add is_conditional flag to lib_blocks for conditional block marking
  await addColumnIfMissing('lib_blocks', 'is_conditional', 'is_conditional INT NOT NULL DEFAULT 0');

  // Migration: add source column to project_instances.
  await addColumnIfMissing('project_instances', 'source', `source TEXT NOT NULL DEFAULT 'manual'`);

  // Migration: add connections column to project_instances.
  await addColumnIfMissing('project_instances', 'connections', `connections TEXT NOT NULL DEFAULT '[]'`);

  // Clear orphaned lib_io_connections records (old approach; now using composite_cm_connections)
  await rawRun(`DELETE FROM lib_io_connections`);

  // User preferences for optional block selections in Type Configuration
  await rawRun(`CREATE TABLE IF NOT EXISTS user_cm_block_prefs (
    id            SERIAL PRIMARY KEY,
    cm_type_name  TEXT NOT NULL,
    enabled_blocks TEXT NOT NULL DEFAULT '[]',
    updated_at    TIMESTAMPTZ DEFAULT NOW()
  )`);

  // User preferences for selected columns in IO imports
  await rawRun(`CREATE TABLE IF NOT EXISTS user_io_column_prefs (
    id            SERIAL PRIMARY KEY,
    import_id     INTEGER NOT NULL,
    active_columns TEXT NOT NULL DEFAULT '[]',
    updated_at    TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(import_id),
    FOREIGN KEY(import_id) REFERENCES io_imports(id) ON DELETE CASCADE
  )`);

  // ── Hardware Module Parameters ─────────────────────────────────────────────────
  // Migration: an earlier version of this table keyed on hw_signal_id. If that shape
  // is detected, drop and recreate with template_id.
  {
    const mpCols = await tableColumns('hw_module_parameters');
    if (mpCols.includes('hw_signal_id')) {
      await rawRun('DROP TABLE hw_module_parameters');
      console.log('[DB] Migration: dropped old hw_module_parameters (hw_signal_id → template_id)');
    }
  }
  await rawRun(`CREATE TABLE IF NOT EXISTS hw_module_parameters (
    id              SERIAL PRIMARY KEY,
    template_id     INTEGER NOT NULL REFERENCES hw_module_templates(id) ON DELETE CASCADE,
    parameter_name  TEXT NOT NULL,
    parameter_value TEXT,
    spare_value     TEXT,
    is_dynamic      BOOLEAN DEFAULT FALSE,
    channel_type    TEXT,
    channel_no      INTEGER,
    parameter_type  TEXT DEFAULT 'module',
    is_visible      BOOLEAN DEFAULT TRUE,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (template_id, parameter_name, channel_no)
  )`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwmp_template ON hw_module_parameters(template_id)`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwmp_param_name ON hw_module_parameters(parameter_name)`);
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_hwmp_channel ON hw_module_parameters(channel_no)`);

  await addColumnIfMissing('hw_module_parameters', 'spare_value', 'spare_value TEXT');
  await addColumnIfMissing('hw_module_parameters', 'is_dynamic', 'is_dynamic BOOLEAN DEFAULT FALSE');
  await addColumnIfMissing('hw_module_parameters', 'is_visible', 'is_visible BOOLEAN DEFAULT TRUE');

  // One-time backfill: populate hw_module_parameters for templates that already have a
  // param_template but no normalized rows yet. Idempotent.
  {
    const pending = await rawAll(`
      SELECT t.id, t.param_template
      FROM hw_module_templates t
      WHERE t.param_template IS NOT NULL AND t.param_template != ''
        AND NOT EXISTS (SELECT 1 FROM hw_module_parameters p WHERE p.template_id = t.id)
    `);
    if (pending.length > 0) {
      const ModuleParameterExtractor = require('./services/moduleParameterExtractor');
      const extractor = new ModuleParameterExtractor();
      let backfilled = 0;
      for (const t of pending) {
        try {
          const params = extractor.parseParamTemplate(t.param_template);
          for (const p of params) {
            await rawRun(
              `INSERT INTO hw_module_parameters
                (template_id, parameter_name, parameter_value, channel_type, channel_no, parameter_type, sort_order)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (template_id, parameter_name, channel_no) DO UPDATE SET
                 parameter_value = EXCLUDED.parameter_value,
                 channel_type    = EXCLUDED.channel_type,
                 parameter_type  = EXCLUDED.parameter_type,
                 sort_order      = EXCLUDED.sort_order`,
              [t.id, p.parameter_name, p.parameter_value ?? null,
                p.channel_type ?? null, p.channel_no ?? null,
                p.parameter_type || 'module', p.sort_order ?? 0]
            );
            backfilled++;
          }
        } catch (_) { /* skip a bad template, don't block startup */ }
      }
      if (backfilled > 0) {
        console.log(`[DB] Backfilled ${backfilled} module parameter rows for ${pending.length} existing templates`);
      }
    }
  }

  // ── Migration: Fix NULL updated_at in projects ──────────────────────
  try {
    const nullProjects = await rawAll(
      `SELECT COUNT(*) as count FROM projects WHERE updated_at IS NULL`
    );
    if (nullProjects[0]?.count > 0) {
      await rawRun(`UPDATE projects SET updated_at = created_at WHERE updated_at IS NULL`);
      console.log(`[DB] Fixed ${nullProjects[0].count} projects with NULL updated_at`);
    }
  } catch (e) {
    console.warn('[DB] Migration: failed to fix NULL updated_at in projects:', e.message);
  }

  // ── Migration: Add reconciliation columns to project_instances ──────────────
  await addColumnIfMissing('project_instances', 'is_imported', 'is_imported BOOLEAN NOT NULL DEFAULT FALSE');
  await addColumnIfMissing('project_instances', 'is_generated', 'is_generated BOOLEAN NOT NULL DEFAULT FALSE');
  await addColumnIfMissing('project_instances', 'reconciliation_status', `reconciliation_status TEXT NOT NULL DEFAULT 'PENDING'`);
  await addColumnIfMissing('project_instances', 'accepted_at', 'accepted_at TIMESTAMPTZ');
  await addColumnIfMissing('project_instances', 'accepted_by', 'accepted_by TEXT');
  await addColumnIfMissing('project_instances', 'last_reconciled_at', 'last_reconciled_at TIMESTAMPTZ');
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_pi_recon_status ON project_instances(project_id, reconciliation_status)`);

  // ── Migration: Refactor project_config from per-controller to per-user-project ──
  // This migration changes project_config scoping from hw_controller_id to user_project.
  // hw_controller_id entries are orphaned (backfill not provided—user re-uploads as needed).
  {
    try {
      const hasUserProject = (await tableColumns('project_config')).includes('user_project');
      const hasHwControllerId = (await tableColumns('project_config')).includes('hw_controller_id');

      if (!hasUserProject) {
        await rawRun('ALTER TABLE project_config ADD COLUMN user_project TEXT');
        console.log('[DB] Migration: Added user_project column to project_config');
      }

      if (hasHwControllerId) {
        try { await rawRun('ALTER TABLE project_config DROP CONSTRAINT IF EXISTS project_config_project_id_hw_controller_key'); } catch (_) {}
        try { await rawRun('ALTER TABLE project_config DROP CONSTRAINT IF EXISTS project_config_project_id_hw_controller_id_key'); } catch (_) {}
        try { await rawRun('ALTER TABLE project_config DROP COLUMN hw_controller_id'); } catch (e) {
          console.log('[DB] Migration: Could not drop hw_controller_id:', e.message);
        }
        console.log('[DB] Migration: Removed hw_controller_id from project_config');
      }

      // Create new unique constraint if not already present
      try {
        await rawRun('ALTER TABLE project_config ADD CONSTRAINT project_config_proj_userproj_unique UNIQUE(project_id, user_project)');
        console.log('[DB] Migration: Added unique constraint (project_id, user_project) to project_config');
      } catch (e) {
        if (!e.message.includes('already exists')) {
          console.log('[DB] Migration: Unique constraint check — may already exist:', e.message);
        }
      }
    } catch (e) {
      console.log('[DB] Migration: project_config refactoring warning:', e.message);
    }
  }

  // ── Migration: link hw_controllers to user_projects (many controllers per user project) ──
  await addColumnIfMissing('hw_controllers', 'user_project', 'user_project TEXT');
  await addColumnIfMissing('project_instances', 'hw_controller_id', 'hw_controller_id INTEGER REFERENCES hw_controllers(id)');
  await rawRun(`CREATE INDEX IF NOT EXISTS idx_pi_hw_controller ON project_instances(hw_controller_id)`);

  // Backfill: existing instances predate hw_controller_id and would all show a
  // blank Controller column (blocking generation). Historically user_project held
  // either an AS/controller name (IO import wrote the AS value straight in) or a
  // real user-project name, so try both readings — never overwriting a value the
  // user already set, and never guessing when the answer is ambiguous.
  try {
    // (a) user_project actually holds a controller tag name (e.g. "AS01").
    const byTag = await rawRun(`
      UPDATE project_instances pi
         SET hw_controller_id = c.id
        FROM hw_controllers c
       WHERE pi.hw_controller_id IS NULL
         AND pi.user_project IS NOT NULL
         AND c.project_id = pi.project_id
         AND UPPER(TRIM(c.T16_Controller_TagName)) = UPPER(TRIM(pi.user_project))
    `);

    // (b) user_project is a genuine user project — usable only when that project
    // owns exactly one controller. With several (AS01 + AS02 in "S88xTest") there
    // is no correct answer, so those stay NULL for the user to choose.
    const byProject = await rawRun(`
      UPDATE project_instances pi
         SET hw_controller_id = sole.id
        FROM (
          SELECT project_id, UPPER(TRIM(user_project)) AS up, MIN(id) AS id
            FROM hw_controllers
           WHERE user_project IS NOT NULL AND TRIM(user_project) <> ''
           GROUP BY project_id, UPPER(TRIM(user_project))
          HAVING COUNT(*) = 1
        ) sole
       WHERE pi.hw_controller_id IS NULL
         AND pi.user_project IS NOT NULL
         AND sole.project_id = pi.project_id
         AND sole.up = UPPER(TRIM(pi.user_project))
    `);

    const n = (byTag?.rowCount || 0) + (byProject?.rowCount || 0);
    if (n > 0) console.log(`[DB] Migration: linked ${n} instance(s) to their controller`);
  } catch (e) {
    console.log('[DB] Migration: instance→controller backfill skipped:', e.message);
  }

  // ── Create hw_config_flat view for denormalized hardware config display ──
  await createHwConfigFlatView();
  await createSymbolTableView();

  // ── Migration: scope Library / Composite CM Types / Unit Types to a project ──
  // Previously global (one shared pool for every project). Each project now owns
  // its own copy — cm_type_name references from composites/unit-types are only
  // unambiguous within one project's scope, so all three move together.
  //
  // Guarded like every other one-off migration in this file: check whether
  // lib_cm_types.project_id already exists before doing any work, so this never
  // re-clones on a later boot. For any project created AFTER this migration has
  // already run once, project_id already has NOT NULL — nothing to backfill for it.
  await migrateLibraryToProjectScope();

  // ── SFC Import System (Milestone 1: SFC Import → Postgres → PCS7 Export) ──
  // Additive-only, isolated feature: round-trip-faithful storage of
  // EquipmentPhases parsed from a SimaticML export (see
  // backend/src/importer/simaticml/). phase_json / raw_tree store the
  // xml2js-parsed subtree verbatim so export can reconstruct valid SimaticML
  // XML without any lossy relational decomposition.
  const sfcStmts = [
    `CREATE TABLE IF NOT EXISTS sfc_imports (
      id              SERIAL PRIMARY KEY,
      project_id      INTEGER NOT NULL REFERENCES projects(id),
      file_name       TEXT NOT NULL,
      file_size_bytes INTEGER,
      document_info   JSONB,
      raw_tree        JSONB,
      phase_count     INTEGER DEFAULT 0,
      imported_by     TEXT,
      imported_at     TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS sfc_equipment_phases (
      id                SERIAL PRIMARY KEY,
      import_id         INTEGER NOT NULL REFERENCES sfc_imports(id),
      folder_id         TEXT NOT NULL,
      name              TEXT NOT NULL,
      folder_path       TEXT,
      phase_json        JSONB NOT NULL,
      chain_count       INTEGER DEFAULT 0,
      step_count        INTEGER DEFAULT 0,
      transition_count  INTEGER DEFAULT 0,
      parameter_count   INTEGER DEFAULT 0,
      selected          BOOLEAN NOT NULL DEFAULT FALSE,
      created_at        TIMESTAMPTZ DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sfc_eph_import ON sfc_equipment_phases(import_id)`,
    `CREATE INDEX IF NOT EXISTS idx_sfc_imports_project ON sfc_imports(project_id)`,
    // EPH pool: phases belong to the project, not to the upload that produced
    // them. import_id / source_file_name are provenance only.
    `ALTER TABLE sfc_equipment_phases ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)`,
    `ALTER TABLE sfc_equipment_phases ADD COLUMN IF NOT EXISTS source_file_name TEXT`,
    `ALTER TABLE sfc_equipment_phases ADD COLUMN IF NOT EXISTS document_info JSONB`,
    `ALTER TABLE sfc_equipment_phases ALTER COLUMN import_id DROP NOT NULL`,
    `UPDATE sfc_equipment_phases p
        SET project_id = i.project_id, source_file_name = i.file_name, document_info = i.document_info
       FROM sfc_imports i
      WHERE p.import_id = i.id AND p.project_id IS NULL`,
    `CREATE INDEX IF NOT EXISTS idx_sfc_eph_project ON sfc_equipment_phases(project_id)`,
  ];
  for (const s of sfcStmts) await rawRun(s);

  console.log('[DB] Schema ready');
}

async function migrateLibraryToProjectScope() {
  // Defensive cleanup: an earlier, since-fixed version of this migration could
  // exit partway through (e.g. mid-clone), leaving duplicate project-scoped
  // clones of the same original row behind (re-running from scratch each boot
  // until it reached NOT NULL). Detect and collapse those duplicates before
  // doing anything else, unconditionally — cheap no-op once clean, and this
  // must run even when the guard below decides there is nothing left to clone.
  await dedupePartialProjectClones();

  // Migration is considered "done" only once project_id is both present AND
  // NOT NULL on every one of the four tables (the final step below). Any one
  // of them still missing or nullable means an earlier boot bailed out
  // partway through — re-enter so it gets finished.
  const tablesToCheck = ['lib_cm_types', 'composite_cm_types', 'unit_types', 'user_cm_block_prefs'];
  let allDone = true;
  for (const t of tablesToCheck) {
    const cols = await rawAll(
      `SELECT is_nullable FROM information_schema.columns WHERE table_name = ? AND column_name = 'project_id'`,
      [t]
    );
    if (!cols.length || cols[0].is_nullable === 'YES') { allDone = false; break; }
  }
  if (allDone) return;

  const projects = await rawAll('SELECT id FROM projects ORDER BY id');
  console.log(`[DB] Migration: scoping library/composites/unit-types to ${projects.length} project(s)…`);

  // 1) Add the column nullable first (existing global rows have no owner yet).
  await rawRun('ALTER TABLE lib_cm_types        ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');
  await rawRun('ALTER TABLE composite_cm_types  ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');
  await rawRun('ALTER TABLE unit_types          ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');
  await rawRun('ALTER TABLE user_cm_block_prefs ADD COLUMN IF NOT EXISTS project_id INTEGER REFERENCES projects(id)');

  // Drop the old GLOBAL uniqueness up front — cloning the same name into every
  // project's scope below would otherwise collide against it immediately.
  // The new per-project unique indexes are added at the end, once every row
  // has an owner.
  await rawRun('ALTER TABLE lib_cm_types        DROP CONSTRAINT IF EXISTS lib_cm_types_name_key');
  await rawRun('ALTER TABLE composite_cm_types  DROP CONSTRAINT IF EXISTS composite_cm_types_name_key');
  await rawRun('ALTER TABLE unit_types          DROP CONSTRAINT IF EXISTS unit_types_name_key');
  await rawRun('ALTER TABLE user_cm_block_prefs DROP CONSTRAINT IF EXISTS user_cm_block_prefs_cm_type_name_key');

  // 2) Snapshot the current global trees before cloning starts overwriting nothing
  // (all clones are INSERTs into the same tables, so read the ORIGINAL rows —
  // the ones with project_id IS NULL — once, up front).
  const origCmTypes = await rawAll('SELECT * FROM lib_cm_types WHERE project_id IS NULL ORDER BY id');
  const origComposites = await rawAll('SELECT * FROM composite_cm_types WHERE project_id IS NULL ORDER BY id');
  const origUnitTypes = await rawAll('SELECT * FROM unit_types WHERE project_id IS NULL ORDER BY id');
  const origBlockPrefs = await rawAll('SELECT * FROM user_cm_block_prefs WHERE project_id IS NULL ORDER BY id');

  console.log(`[DB] Migration: source snapshot — ${origCmTypes.length} lib_cm_types, ${origComposites.length} composite_cm_types, ${origUnitTypes.length} unit_types, ${origBlockPrefs.length} user_cm_block_prefs`);

  if (projects.length === 0) {
    // No projects exist yet — nothing to clone into. Leave the original (global)
    // rows with project_id NULL for now; they'll simply be orphaned/unreachable
    // once the NOT NULL constraint below is added on a later boot after a project
    // exists. To avoid ever deadlocking (constraint added while rows are NULL),
    // skip adding NOT NULL/UNIQUE here — a future boot will re-enter this function
    // (project_id column already exists is only checked on lib_cm_types, so guard
    // via a marker column count instead).
    console.log('[DB] Migration: no projects exist yet — leaving global rows unscoped for now, will finish once a project is created.');
    return;
  }

  // Preload full child trees for the original data once (shared across all
  // per-project clones below).
  const blocksByCmType = new Map();       // cmTypeId -> [block rows]
  const varsByBlock = new Map();          // blockId -> [var rows]
  const linksByVar = new Map();           // varId -> [target_lib_id]
  const msgsByBlock = new Map();          // blockId -> [msg rows]
  const rolesByCmType = new Map();        // cmTypeId -> [role rows]

  for (const cm of origCmTypes) {
    const blocks = await rawAll('SELECT * FROM lib_blocks WHERE cm_type_id = ? ORDER BY id', [cm.id]);
    blocksByCmType.set(cm.id, blocks);
    for (const blk of blocks) {
      const vars = await rawAll('SELECT * FROM lib_variables WHERE block_id = ? ORDER BY id', [blk.id]);
      varsByBlock.set(blk.id, vars);
      for (const v of vars) {
        const links = await rawAll('SELECT target_lib_id FROM lib_var_links WHERE var_id = ? ORDER BY id', [v.id]);
        linksByVar.set(v.id, links.map(l => l.target_lib_id));
      }
      const msgs = await rawAll('SELECT * FROM lib_messages WHERE block_id = ? ORDER BY id', [blk.id]);
      msgsByBlock.set(blk.id, msgs);
    }
    const roles = await rawAll('SELECT * FROM lib_em_roles WHERE cm_type_id = ? ORDER BY id', [cm.id]);
    rolesByCmType.set(cm.id, roles);
  }

  const membersByComposite = new Map();   // compositeId -> [member rows]
  const connsByComposite = new Map();     // compositeId -> [connection rows]
  const matrixColsByComposite = new Map();// compositeId -> [column rows]
  const matrixModesByComposite = new Map();// compositeId -> [{mode row, cells:[...]}]

  for (const comp of origComposites) {
    membersByComposite.set(comp.id, await rawAll('SELECT * FROM composite_cm_members WHERE composite_id = ? ORDER BY id', [comp.id]));
    connsByComposite.set(comp.id, await rawAll('SELECT * FROM composite_cm_connections WHERE composite_id = ? ORDER BY id', [comp.id]));
    matrixColsByComposite.set(comp.id, await rawAll('SELECT * FROM composite_matrix_columns WHERE composite_id = ? ORDER BY id', [comp.id]));
    const modes = await rawAll('SELECT * FROM composite_matrix_modes WHERE composite_id = ? ORDER BY id', [comp.id]);
    const modesWithCells = [];
    for (const mode of modes) {
      const cells = await rawAll('SELECT * FROM composite_matrix_cells WHERE mode_id = ? ORDER BY id', [mode.id]);
      modesWithCells.push({ mode, cells });
    }
    matrixModesByComposite.set(comp.id, modesWithCells);
  }

  const membersByUnitType = new Map();      // unitTypeId -> [member rows]
  const rolesByMember = new Map();          // memberId -> [role rows]
  const connsByUnitType = new Map();        // unitTypeId -> [connection rows]

  for (const ut of origUnitTypes) {
    const members = await rawAll('SELECT * FROM unit_type_members WHERE unit_type_id = ? ORDER BY id', [ut.id]);
    membersByUnitType.set(ut.id, members);
    for (const m of members) {
      rolesByMember.set(m.id, await rawAll('SELECT * FROM unit_type_member_roles WHERE member_id = ? ORDER BY id', [m.id]));
    }
    connsByUnitType.set(ut.id, await rawAll('SELECT * FROM unit_type_member_connections WHERE unit_type_id = ? ORDER BY id', [ut.id]));
  }

  // 3) Clone the whole tree into every project, remapping FKs as we go.
  let totalCmClones = 0, totalCompClones = 0, totalUtClones = 0;

  for (const proj of projects) {
    // ── lib_cm_types tree ──
    const cmIdMap = new Map(); // origCmTypeId -> new cloned id
    for (const cm of origCmTypes) {
      const row = await rawRun(
        `INSERT INTO lib_cm_types (project_id, name, cm_type, comment, sampling_time, loaded_at)
         VALUES (?,?,?,?,?,?)`,
        [proj.id, cm.name, cm.cm_type, cm.comment, cm.sampling_time, cm.loaded_at]
      );
      const newCmId = row.lastInsertRowid;
      cmIdMap.set(cm.id, newCmId);
      totalCmClones++;

      for (const blk of (blocksByCmType.get(cm.id) || [])) {
        const blkRow = await rawRun(
          `INSERT INTO lib_blocks (cm_type_id, name, comment, optional, sort_order, is_conditional)
           VALUES (?,?,?,?,?,?)`,
          [newCmId, blk.name, blk.comment, blk.optional, blk.sort_order, blk.is_conditional]
        );
        const newBlkId = blkRow.lastInsertRowid;

        for (const v of (varsByBlock.get(blk.id) || [])) {
          const varRow = await rawRun(
            `INSERT INTO lib_variables
               (block_id, lib_id, name, dir, dtype, val, comment, vtype, enumeration, negation, sort_order, is_valid)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
            [newBlkId, v.lib_id, v.name, v.dir, v.dtype, v.val, v.comment, v.vtype,
             v.enumeration, v.negation, v.sort_order, v.is_valid]
          );
          const newVarId = varRow.lastInsertRowid;
          for (const targetLibId of (linksByVar.get(v.id) || [])) {
            await rawRun('INSERT INTO lib_var_links (var_id, target_lib_id) VALUES (?,?)', [newVarId, targetLibId]);
          }
        }

        for (const m of (msgsByBlock.get(blk.id) || [])) {
          await rawRun(
            `INSERT INTO lib_messages (block_id, name, batch, cls, event, origin, osarea, prio, ack, sort_order)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
            [newBlkId, m.name, m.batch, m.cls, m.event, m.origin, m.osarea, m.prio, m.ack, m.sort_order]
          );
        }
      }

      for (const r of (rolesByCmType.get(cm.id) || [])) {
        await rawRun(
          'INSERT INTO lib_em_roles (cm_type_id, role, sort_order, role_kind) VALUES (?,?,?,?)',
          [newCmId, r.role, r.sort_order, r.role_kind]
        );
      }
    }

    // ── user_cm_block_prefs (keyed by cm_type_name, not id — clone verbatim per project) ──
    for (const p of origBlockPrefs) {
      await rawRun(
        `INSERT INTO user_cm_block_prefs (project_id, cm_type_name, enabled_blocks, updated_at)
         VALUES (?,?,?,?)`,
        [proj.id, p.cm_type_name, p.enabled_blocks, p.updated_at]
      );
    }

    // ── composite_cm_types tree ──
    const compIdMap = new Map(); // origCompositeId -> new cloned id
    for (const comp of origComposites) {
      const row = await rawRun(
        `INSERT INTO composite_cm_types (project_id, name, description, created_at, is_matrix)
         VALUES (?,?,?,?,?)`,
        [proj.id, comp.name, comp.description, comp.created_at, comp.is_matrix]
      );
      const newCompId = row.lastInsertRowid;
      compIdMap.set(comp.id, newCompId);
      totalCompClones++;

      for (const m of (membersByComposite.get(comp.id) || [])) {
        await rawRun(
          `INSERT INTO composite_cm_members
             (composite_id, cm_type_name, hierarchy_folder, name_prefix, name_suffix, is_primary, sort_order, scope, roles)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [newCompId, m.cm_type_name, m.hierarchy_folder, m.name_prefix, m.name_suffix,
           m.is_primary, m.sort_order, m.scope, m.roles]
        );
      }

      for (const c of (connsByComposite.get(comp.id) || [])) {
        await rawRun(
          `INSERT INTO composite_cm_connections
             (composite_id, from_member_idx, from_var_name, to_member_idx, to_var_name, sort_order, conn_type, static_value)
           VALUES (?,?,?,?,?,?,?,?)`,
          [newCompId, c.from_member_idx, c.from_var_name, c.to_member_idx, c.to_var_name,
           c.sort_order, c.conn_type, c.static_value]
        );
      }

      const colIdMap = new Map(); // not needed by name, but kept for symmetry/clarity
      for (const col of (matrixColsByComposite.get(comp.id) || [])) {
        await rawRun(
          'INSERT INTO composite_matrix_columns (composite_id, column_name, sort_order) VALUES (?,?,?)',
          [newCompId, col.column_name, col.sort_order]
        );
      }

      for (const { mode, cells } of (matrixModesByComposite.get(comp.id) || [])) {
        const modeRow = await rawRun(
          'INSERT INTO composite_matrix_modes (composite_id, mode_nr, mode_name, sort_order) VALUES (?,?,?,?)',
          [newCompId, mode.mode_nr, mode.mode_name, mode.sort_order]
        );
        const newModeId = modeRow.lastInsertRowid;
        for (const cell of cells) {
          await rawRun(
            'INSERT INTO composite_matrix_cells (mode_id, column_name, value) VALUES (?,?,?)',
            [newModeId, cell.column_name, cell.value]
          );
        }
      }
    }

    // ── unit_types tree ──
    for (const ut of origUnitTypes) {
      const row = await rawRun(
        `INSERT INTO unit_types (project_id, name, description, created_at)
         VALUES (?,?,?,?)`,
        [proj.id, ut.name, ut.description, ut.created_at]
      );
      const newUtId = row.lastInsertRowid;
      totalUtClones++;

      const memberIdMap = new Map(); // origMemberId -> new cloned member id
      for (const m of (membersByUnitType.get(ut.id) || [])) {
        const newCompositeCmId = m.composite_cm_id != null ? compIdMap.get(m.composite_cm_id) ?? null : null;
        const mRow = await rawRun(
          `INSERT INTO unit_type_members
             (unit_type_id, alias, cm_type_name, hierarchy_folder, sort_order, composite_cm_id)
           VALUES (?,?,?,?,?,?)`,
          [newUtId, m.alias, m.cm_type_name, m.hierarchy_folder, m.sort_order, newCompositeCmId]
        );
        const newMemberId = mRow.lastInsertRowid;
        memberIdMap.set(m.id, newMemberId);

        for (const r of (rolesByMember.get(m.id) || [])) {
          await rawRun(
            `INSERT INTO unit_type_member_roles
               (member_id, role, assigned_alias, source_member_idx, target_member_idx)
             VALUES (?,?,?,?,?)`,
            [newMemberId, r.role, r.assigned_alias, r.source_member_idx, r.target_member_idx]
          );
        }
      }

      for (const c of (connsByUnitType.get(ut.id) || [])) {
        await rawRun(
          `INSERT INTO unit_type_member_connections
             (unit_type_id, from_alias, from_sub_idx, from_var_name, to_alias, to_sub_idx, to_var_name,
              conn_type, static_value, sort_order, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          [newUtId, c.from_alias, c.from_sub_idx, c.from_var_name, c.to_alias, c.to_sub_idx, c.to_var_name,
           c.conn_type, c.static_value, c.sort_order, c.created_at]
        );
      }
    }
  }

  console.log(`[DB] Migration: cloned ${totalCmClones} lib_cm_types, ${totalCompClones} composite_cm_types, ${totalUtClones} unit_types across ${projects.length} project(s)`);

  // 4) Remove the now-superseded global (project_id IS NULL) rows. Deleting
  // lib_cm_types/composite_cm_types/unit_types cascades to their children via
  // FK ON DELETE CASCADE where declared; child tables without a project_id of
  // their own (lib_blocks, composite_cm_members, unit_type_members, etc.) are
  // only ever reached through these parents, so removing the orphaned parents
  // is sufficient — nothing else references the old (NULL) rows once cloning
  // above is complete.
  for (const cm of origCmTypes) {
    const blockIds = (await rawAll('SELECT id FROM lib_blocks WHERE cm_type_id = ?', [cm.id])).map(r => r.id);
    for (const bid of blockIds) {
      const varIds = (await rawAll('SELECT id FROM lib_variables WHERE block_id = ?', [bid])).map(r => r.id);
      for (const vid of varIds) await rawRun('DELETE FROM lib_var_links WHERE var_id = ?', [vid]);
      await rawRun('DELETE FROM lib_variables WHERE block_id = ?', [bid]);
      await rawRun('DELETE FROM lib_messages WHERE block_id = ?', [bid]);
    }
    await rawRun('DELETE FROM lib_blocks WHERE cm_type_id = ?', [cm.id]);
    await rawRun('DELETE FROM lib_em_roles WHERE cm_type_id = ?', [cm.id]);
  }
  await rawRun('DELETE FROM lib_cm_types WHERE project_id IS NULL');
  await rawRun('DELETE FROM user_cm_block_prefs WHERE project_id IS NULL');

  for (const comp of origComposites) {
    const modeIds = (await rawAll('SELECT id FROM composite_matrix_modes WHERE composite_id = ?', [comp.id])).map(r => r.id);
    for (const mid of modeIds) await rawRun('DELETE FROM composite_matrix_cells WHERE mode_id = ?', [mid]);
    await rawRun('DELETE FROM composite_matrix_modes WHERE composite_id = ?', [comp.id]);
    await rawRun('DELETE FROM composite_matrix_columns WHERE composite_id = ?', [comp.id]);
    await rawRun('DELETE FROM composite_cm_connections WHERE composite_id = ?', [comp.id]);
    await rawRun('DELETE FROM composite_cm_members WHERE composite_id = ?', [comp.id]);
  }
  await rawRun('DELETE FROM composite_cm_types WHERE project_id IS NULL');

  // unit_instances.unit_type_id points at the original (soon-to-be-deleted) row.
  // Repoint every instance to the first project's clone of its unit type before
  // the originals are removed — an instance always belongs to exactly one
  // project, so that project's own clone is the correct target.
  for (const ut of origUnitTypes) {
    const instances = await rawAll('SELECT id, project_id FROM unit_instances WHERE unit_type_id = ?', [ut.id]);
    for (const inst of instances) {
      const clone = await rawAll(
        'SELECT id FROM unit_types WHERE project_id = ? AND name = ? LIMIT 1',
        [inst.project_id, ut.name]
      );
      if (clone.length) {
        await rawRun('UPDATE unit_instances SET unit_type_id = ? WHERE id = ?', [clone[0].id, inst.id]);
      }
    }
  }

  for (const ut of origUnitTypes) {
    const memberIds = (await rawAll('SELECT id FROM unit_type_members WHERE unit_type_id = ?', [ut.id])).map(r => r.id);
    for (const mid of memberIds) await rawRun('DELETE FROM unit_type_member_roles WHERE member_id = ?', [mid]);
    await rawRun('DELETE FROM unit_type_members WHERE unit_type_id = ?', [ut.id]);
    await rawRun('DELETE FROM unit_type_member_connections WHERE unit_type_id = ?', [ut.id]);
  }
  await rawRun('DELETE FROM unit_types WHERE project_id IS NULL');

  // 5) Now that every row has an owner, enforce NOT NULL + the new per-project
  // uniqueness. Old global UNIQUE(name) constraints are dropped first (their
  // auto-generated names follow Postgres's default <table>_<col>_key pattern).
  await rawRun('ALTER TABLE lib_cm_types ALTER COLUMN project_id SET NOT NULL');
  await rawRun('ALTER TABLE lib_cm_types DROP CONSTRAINT IF EXISTS lib_cm_types_name_key');
  await rawRun('CREATE UNIQUE INDEX IF NOT EXISTS uq_lib_cm_types_proj_name ON lib_cm_types(project_id, name)');

  await rawRun('ALTER TABLE composite_cm_types ALTER COLUMN project_id SET NOT NULL');
  await rawRun('ALTER TABLE composite_cm_types DROP CONSTRAINT IF EXISTS composite_cm_types_name_key');
  await rawRun('CREATE UNIQUE INDEX IF NOT EXISTS uq_composite_cm_types_proj_name ON composite_cm_types(project_id, name)');

  await rawRun('ALTER TABLE unit_types ALTER COLUMN project_id SET NOT NULL');
  await rawRun('ALTER TABLE unit_types DROP CONSTRAINT IF EXISTS unit_types_name_key');
  await rawRun('CREATE UNIQUE INDEX IF NOT EXISTS uq_unit_types_proj_name ON unit_types(project_id, name)');

  await rawRun('ALTER TABLE user_cm_block_prefs ALTER COLUMN project_id SET NOT NULL');
  await rawRun('ALTER TABLE user_cm_block_prefs DROP CONSTRAINT IF EXISTS user_cm_block_prefs_cm_type_name_key');
  await rawRun('CREATE UNIQUE INDEX IF NOT EXISTS uq_user_cm_block_prefs_proj_name ON user_cm_block_prefs(project_id, cm_type_name)');

  console.log('[DB] Migration: library/composites/unit-types are now project-scoped');
}

// Creates hw_config_flat VIEW that denormalizes station + slot config data
// for bulk export/import and reporting. Always mirrors hw_signals truth — not a table.
async function createHwConfigFlatView() {
  try {
    await rawRun(`
      CREATE OR REPLACE VIEW hw_config_flat AS
      SELECT
        s.hw_import_id,
        s.station_address,
        s.station_name,
        s.ip_address,
        s.subsystem_no,
        s.router_address,
        s.as_assignment,
        s.slot,
        s.subslot_no,
        s.module_order_no,
        s.module_name,
        s.signal_type,
        s.pip_no,
        s.potential_group,
        -- PA-Profile now sourced from hw_slot_subslots.child_order_no (the generic
        -- per-node "what's plugged in here" column); pa_profile kept as a COALESCE
        -- fallback for rows captured before child_order_no was populated.
        COALESCE(ss.child_order_no, s.pa_profile) AS pa_profile
      FROM hw_signals s
      LEFT JOIN hw_slot_subslots ss
        ON ss.hw_import_id    = s.hw_import_id
       AND ss.station_address = s.station_address
       AND ss.slot            = s.slot
       AND ss.subslot_no IS NOT DISTINCT FROM s.subslot_no
      WHERE s.module_order_no != 'PLACEHOLDER'
      ORDER BY s.station_address, s.slot, s.subslot_no;
    `);
  } catch (e) {
    console.error('[DB] Failed to create hw_config_flat view:', e.message);
  }
}

// Creates a view for Symbol Table: flattens all tagged channels grouped by station/slot
// Querying this view eliminates all JavaScript-side grouping/processing
async function createSymbolTableView() {
  try {
    await rawRun(`
      CREATE OR REPLACE VIEW symbol_table_flat AS
      SELECT
        s.hw_import_id,
        s.station_address,
        s.station_name,
        s.slot,
        s.subslot_no,
        s.channel,
        s.tag,
        s.description,
        s.signal_type,
        s.module_order_no,
        -- The slot's own module_order_no is often a generic GSD device path (PA
        -- transmitter slots) — the template that actually carries this signal's
        -- catalogue in_identifier/out_identifier (e.g. "ID") lives under the
        -- resolved profile instead. Same COALESCE hw_config_flat already uses.
        COALESCE(ss.child_order_no, s.pa_profile) AS pa_profile
      FROM hw_signals s
      LEFT JOIN hw_slot_subslots ss
        ON ss.hw_import_id    = s.hw_import_id
       AND ss.station_address = s.station_address
       AND ss.slot            = s.slot
       AND ss.subslot_no IS NOT DISTINCT FROM s.subslot_no
      WHERE s.tag IS NOT NULL
      ORDER BY s.station_address, s.slot, s.subslot_no, s.channel;
    `);
  } catch (e) {
    console.error('[DB] Failed to create symbol_table_flat view:', e.message);
  }
}

// Collapses duplicate (project_id, name) clones left behind by an interrupted
// earlier run of migrateLibraryToProjectScope() — keeps the clone with the most
// child rows (the most complete one) per (project_id, name) group and deletes
// the rest, repointing unit_instances first so no FK is left dangling. A no-op
// once the migration has run cleanly (there are never duplicates then).
async function dedupePartialProjectClones() {
  const hasProjectId = (await tableColumns('lib_cm_types')).includes('project_id');
  if (!hasProjectId) return; // nothing to dedupe before project_id even exists

  // lib_cm_types: keep the one with the most lib_blocks.
  const cmDupes = await rawAll(`
    SELECT project_id, name, array_agg(id ORDER BY id) AS ids
    FROM lib_cm_types WHERE project_id IS NOT NULL
    GROUP BY project_id, name HAVING COUNT(*) > 1
  `);
  for (const d of cmDupes) {
    const scored = [];
    for (const id of d.ids) {
      const n = (await rawGet('SELECT COUNT(*) AS n FROM lib_blocks WHERE cm_type_id = ?', [id])).n;
      scored.push({ id, n: Number(n) });
    }
    scored.sort((a, b) => b.n - a.n);
    const [, ...losers] = scored;
    for (const l of losers) {
      const blockIds = (await rawAll('SELECT id FROM lib_blocks WHERE cm_type_id = ?', [l.id])).map(r => r.id);
      for (const bid of blockIds) {
        const varIds = (await rawAll('SELECT id FROM lib_variables WHERE block_id = ?', [bid])).map(r => r.id);
        for (const vid of varIds) await rawRun('DELETE FROM lib_var_links WHERE var_id = ?', [vid]);
        await rawRun('DELETE FROM lib_variables WHERE block_id = ?', [bid]);
        await rawRun('DELETE FROM lib_messages WHERE block_id = ?', [bid]);
      }
      await rawRun('DELETE FROM lib_blocks WHERE cm_type_id = ?', [l.id]);
      await rawRun('DELETE FROM lib_em_roles WHERE cm_type_id = ?', [l.id]);
      await rawRun('DELETE FROM lib_cm_types WHERE id = ?', [l.id]);
    }
  }

  // composite_cm_types: keep the one with the most composite_cm_members.
  const compDupes = await rawAll(`
    SELECT project_id, name, array_agg(id ORDER BY id) AS ids
    FROM composite_cm_types WHERE project_id IS NOT NULL
    GROUP BY project_id, name HAVING COUNT(*) > 1
  `);
  for (const d of compDupes) {
    const scored = [];
    for (const id of d.ids) {
      const n = (await rawGet('SELECT COUNT(*) AS n FROM composite_cm_members WHERE composite_id = ?', [id])).n;
      scored.push({ id, n: Number(n) });
    }
    scored.sort((a, b) => b.n - a.n);
    const [, ...losers] = scored;
    for (const l of losers) {
      const modeIds = (await rawAll('SELECT id FROM composite_matrix_modes WHERE composite_id = ?', [l.id])).map(r => r.id);
      for (const mid of modeIds) await rawRun('DELETE FROM composite_matrix_cells WHERE mode_id = ?', [mid]);
      await rawRun('DELETE FROM composite_matrix_modes WHERE composite_id = ?', [l.id]);
      await rawRun('DELETE FROM composite_matrix_columns WHERE composite_id = ?', [l.id]);
      await rawRun('DELETE FROM composite_cm_connections WHERE composite_id = ?', [l.id]);
      await rawRun('DELETE FROM composite_cm_members WHERE composite_id = ?', [l.id]);
      await rawRun('DELETE FROM composite_cm_types WHERE id = ?', [l.id]);
    }
  }

  // unit_types: keep the one with the most unit_type_members; repoint any
  // unit_instances pointing at a loser to the winner first.
  const utDupes = await rawAll(`
    SELECT project_id, name, array_agg(id ORDER BY id) AS ids
    FROM unit_types WHERE project_id IS NOT NULL
    GROUP BY project_id, name HAVING COUNT(*) > 1
  `);
  for (const d of utDupes) {
    const scored = [];
    for (const id of d.ids) {
      const n = (await rawGet('SELECT COUNT(*) AS n FROM unit_type_members WHERE unit_type_id = ?', [id])).n;
      scored.push({ id, n: Number(n) });
    }
    scored.sort((a, b) => b.n - a.n);
    const [winner, ...losers] = scored;
    for (const l of losers) {
      await rawRun('UPDATE unit_instances SET unit_type_id = ? WHERE unit_type_id = ?', [winner.id, l.id]);
      const memberIds = (await rawAll('SELECT id FROM unit_type_members WHERE unit_type_id = ?', [l.id])).map(r => r.id);
      for (const mid of memberIds) await rawRun('DELETE FROM unit_type_member_roles WHERE member_id = ?', [mid]);
      await rawRun('DELETE FROM unit_type_members WHERE unit_type_id = ?', [l.id]);
      await rawRun('DELETE FROM unit_type_member_connections WHERE unit_type_id = ?', [l.id]);
      await rawRun('DELETE FROM unit_types WHERE id = ?', [l.id]);
    }
  }

  // user_cm_block_prefs: keep any one (no children) — just collapse exact dupes.
  const prefDupes = await rawAll(`
    SELECT project_id, cm_type_name, array_agg(id ORDER BY id) AS ids
    FROM user_cm_block_prefs WHERE project_id IS NOT NULL
    GROUP BY project_id, cm_type_name HAVING COUNT(*) > 1
  `);
  for (const d of prefDupes) {
    const [, ...losers] = d.ids;
    for (const id of losers) await rawRun('DELETE FROM user_cm_block_prefs WHERE id = ?', [id]);
  }

  const total = cmDupes.length + compDupes.length + utDupes.length + prefDupes.length;
  if (total > 0) {
    console.log(`[DB] Migration: cleaned up ${total} duplicate clone group(s) left by an earlier partial run`);
  }
}

// Records which app version last migrated this database (used to name pre-upgrade
// backups and to diagnose support cases). Call after ensureSchema() succeeds.
async function recordAppVersion(version) {
  await rawRun(`CREATE TABLE IF NOT EXISTS app_meta (
    key        TEXT PRIMARY KEY,
    value      TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await rawRun(
    `INSERT INTO app_meta (key, value) VALUES ('app_version', ?)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
     RETURNING key`, // explicit RETURNING: rawRun would otherwise append "RETURNING id"
    [String(version)],
  );
}

module.exports = { initDb, getDb, ensureSchema, recordAppVersion };
