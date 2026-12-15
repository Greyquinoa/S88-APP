// src/services/projectCopy.js — deep copy of everything a project owns ("Save As").
//
// A project is not one row: it owns a tree of ~60 tables (library, composites,
// unit types, hardware, IO/EPH-EM/SFC imports, signal mappings, ...). Copying it
// means inserting a duplicate of every owned row with fresh ids, and rewriting
// every column that points at another copied row so the copy references its own
// rows — never the source project's.
//
// How: everything runs server-side inside the caller's transaction.
//   1. For each table (parents first) select the source rows and allocate a new
//      id from the table's own sequence into a temp map (tbl, old_id, new_id).
//   2. With every id allocated up front, INSERT … SELECT each table, swapping the
//      id, project_id and every reference column through the map. Because all
//      ids are known before any insert, forward and self references (folder →
//      parent folder, instance → unit instance) resolve without a second pass.
//
// TABLES is the single source of truth. Many references are NOT declared as FKs
// in the schema (e.g. project_instances.composite_id, io_tags.hierarchy_node_id),
// so they are listed explicitly under `refs`. assertSpecCoversSchema() refuses to
// run if a project-owned table exists that this spec doesn't know about, so a
// newly added table fails closed instead of being silently left out of copies.
'use strict';

// owner:  'project'                → rows WHERE project_id = <source>
//         { parent, col }          → rows whose `col` points at a copied `parent` row
// alsoOwnedBy: extra parent link that also makes a row part of the project
//         (rows created before the direct project_id column was populated).
// refs:   { column: table } — columns holding ids of other copied rows.
// noId:   table has no id column (1:1 child keyed by its parent).
// rename: { column: (np) => sqlExpr } — for globally unique columns; each np()
//         call binds the new project name as a parameter and returns its placeholder.
const TABLES = [
  { table: 'project_user_projects',        owner: 'project' },
  { table: 'project_cmt_profiles',         owner: 'project' },
  { table: 'user_cm_block_prefs',          owner: 'project' },
  { table: 'project_config',               owner: 'project' },
  { table: 'project_config_devices',       owner: 'project' },

  // Library (project-scoped CM / EM / EPH types)
  { table: 'lib_cm_types',                 owner: 'project' },
  { table: 'lib_blocks',                   owner: { parent: 'lib_cm_types', col: 'cm_type_id' } },
  { table: 'lib_variables',                owner: { parent: 'lib_blocks',   col: 'block_id' } },
  { table: 'lib_var_links',                owner: { parent: 'lib_variables', col: 'var_id' } },
  { table: 'lib_messages',                 owner: { parent: 'lib_blocks',   col: 'block_id' } },
  { table: 'lib_em_roles',                 owner: { parent: 'lib_cm_types', col: 'cm_type_id' } },
  { table: 'lib_io_connections',           owner: { parent: 'lib_cm_types', col: 'cm_type_id' } },

  // Composite CM types + matrix
  { table: 'composite_cm_types',           owner: 'project' },
  { table: 'composite_cm_members',         owner: { parent: 'composite_cm_types', col: 'composite_id' } },
  { table: 'composite_cm_connections',     owner: { parent: 'composite_cm_types', col: 'composite_id' } },
  { table: 'composite_matrix_columns',     owner: { parent: 'composite_cm_types', col: 'composite_id' } },
  { table: 'composite_matrix_modes',       owner: { parent: 'composite_cm_types', col: 'composite_id' } },
  { table: 'composite_matrix_cells',       owner: { parent: 'composite_matrix_modes', col: 'mode_id' } },
  { table: 'composite_matrix_steps',       owner: { parent: 'composite_matrix_modes', col: 'mode_id' } },

  // Unit types + unit instances
  { table: 'unit_types',                   owner: 'project' },
  { table: 'unit_type_members',            owner: { parent: 'unit_types', col: 'unit_type_id' },
                                           refs: { composite_cm_id: 'composite_cm_types' } },
  { table: 'unit_type_member_roles',       owner: { parent: 'unit_type_members', col: 'member_id' } },
  { table: 'unit_type_member_connections', owner: { parent: 'unit_types', col: 'unit_type_id' } },
  { table: 'unit_instances',               owner: 'project', refs: { unit_type_id: 'unit_types' } },
  { table: 'unit_resolved_connections',    owner: 'project', refs: { unit_instance_id: 'unit_instances' } },
  { table: 'project_hierarchy_folders',    owner: 'project',
                                           refs: { parent_id: 'project_hierarchy_folders',
                                                   source_unit_instance_id: 'unit_instances' } },

  // Hardware
  { table: 'hw_controllers',               owner: 'project' },
  { table: 'hw_fieldbuses',                owner: { parent: 'hw_controllers', col: 'hw_controller_id' } },
  { table: 'hw_imports',                   owner: 'project',
                                           alsoOwnedBy: { parent: 'hw_controllers', col: 'hw_controller_id' },
                                           refs: { hw_controller_id: 'hw_controllers' } },
  { table: 'hw_signals',                   owner: { parent: 'hw_imports', col: 'hw_import_id' } },
  { table: 'hw_excel_raw',                 owner: { parent: 'hw_imports', col: 'hw_import_id' } },
  { table: 'hw_slot_subslots',             owner: { parent: 'hw_imports', col: 'hw_import_id' } },
  { table: 'hw_generated_cfgs',            owner: { parent: 'hw_imports', col: 'hw_import_id' } },
  { table: 'mrp_configs',                  owner: { parent: 'hw_imports', col: 'hw_import_id' } },
  { table: 'mrp_device_roles',             owner: { parent: 'mrp_configs', col: 'mrp_config_id' } },
  { table: 'mrp_port_links',               owner: { parent: 'mrp_configs', col: 'mrp_config_id' } },

  // Instances (the working set) — references folders, controllers, composites
  { table: 'project_instances',            owner: 'project',
                                           refs: { folder_id: 'project_hierarchy_folders',
                                                   hw_controller_id: 'hw_controllers',
                                                   composite_id: 'composite_cm_types',
                                                   source_unit_instance_id: 'unit_instances' } },

  // IO import
  // io_column_mappings.name is unique across ALL projects, and transient maps
  // encode their import id in the name (__io_instances_<importId>) — so the
  // copy gets the new import id, and named maps get a project-qualified name.
  { table: 'io_column_mappings',           owner: 'project',
                                           rename: { name: (np) => `CASE
      WHEN t.name ~ '^__io_instances_[0-9]+$' THEN '__io_instances_' || COALESCE(
        (SELECT r.new_id FROM _copy_map r WHERE r.tbl = 'io_imports'
           AND r.old_id = substring(t.name from '[0-9]+$')::bigint)::text,
        substring(t.name from '[0-9]+$') || '_' || m.new_id)
      WHEN EXISTS (SELECT 1 FROM io_column_mappings x WHERE x.name = t.name || ' (' || ${np()} || ')')
        THEN t.name || ' (' || ${np()} || ') #' || m.new_id
      ELSE t.name || ' (' || ${np()} || ')'
    END` } },
  { table: 'io_hierarchy_configs',         owner: 'project',
                                           alsoOwnedBy: { parent: 'io_column_mappings', col: 'column_map_id' },
                                           refs: { column_map_id: 'io_column_mappings' } },
  { table: 'io_function_map_configs',      owner: 'project' },
  { table: 'io_function_mappings',         owner: { parent: 'io_function_map_configs', col: 'config_id' } },
  { table: 'io_imports',                   owner: 'project',
                                           refs: { column_map_id: 'io_column_mappings',
                                                   source_column_map_id: 'io_column_mappings',
                                                   function_map_id: 'io_function_map_configs' } },
  { table: 'io_import_files',              owner: { parent: 'io_imports', col: 'import_id' }, noId: true },
  { table: 'io_hierarchy_nodes',           owner: { parent: 'io_imports', col: 'import_id' },
                                           refs: { parent_id: 'io_hierarchy_nodes',
                                                   promoted_folder_id: 'project_hierarchy_folders' } },
  { table: 'io_tags',                      owner: { parent: 'io_imports', col: 'import_id' },
                                           refs: { hierarchy_node_id: 'io_hierarchy_nodes' } },
  { table: 'io_validation_log',            owner: { parent: 'io_imports', col: 'import_id' },
                                           refs: { tag_id: 'io_tags' } },
  { table: 'io_audit_trail',               owner: { parent: 'io_imports', col: 'import_id' },
                                           refs: { tag_id: 'io_tags' } },
  { table: 'user_io_column_prefs',         owner: { parent: 'io_imports', col: 'import_id' } },

  // EPH / EM import
  { table: 'eph_em_type_mapping_configs',  owner: 'project' },
  { table: 'eph_em_column_mappings',       owner: 'project' },
  { table: 'eph_em_function_map_configs',  owner: 'project' },
  { table: 'eph_em_function_mappings',     owner: { parent: 'eph_em_function_map_configs', col: 'config_id' } },
  { table: 'eph_em_imports',               owner: 'project',
                                           refs: { column_map_id: 'eph_em_column_mappings',
                                                   function_map_id: 'eph_em_function_map_configs' } },
  { table: 'eph_em_import_rows',           owner: { parent: 'eph_em_imports', col: 'import_id' } },

  // SFC / EPH pool
  { table: 'sfc_imports',                  owner: 'project' },
  { table: 'sfc_equipment_phases',         owner: 'project', refs: { import_id: 'sfc_imports' } },

  // Per-instance generated / overridden data
  { table: 'signal_mappings',              owner: 'project', refs: { hw_signal_id: 'hw_signals' } },
  { table: 'instance_ios',                 owner: 'project',
                                           refs: { hw_signal_id: 'hw_signals',
                                                   io_connection_id: 'lib_io_connections' } },
  { table: 'instance_derived_values',      owner: 'project', refs: { io_tag_id: 'io_tags' } },
  { table: 'instance_matrix_overrides',    owner: 'project' },
];

// Project-linked tables deliberately NOT copied:
//  - project_members: sharing is not inherited; the copy belongs to whoever saved it.
//  - audit_log:       history describes what happened to the source project.
const EXCLUDED = new Set(['projects', 'project_members', 'audit_log']);

const SPEC_BY_TABLE = new Map(TABLES.map(s => [s.table, s]));

// Tables whose id maps the caller needs to translate client-side ids (the
// unsaved working set references the source project's folders/controllers/composites).
const WORKING_SET_REF_TABLES = ['project_hierarchy_folders', 'hw_controllers', 'composite_cm_types'];

let _specVerified = false;

// Fail closed: every table carrying a project_id, and every table with a declared
// FK into a copied table, must be in TABLES or EXCLUDED.
async function assertSpecCoversSchema(db) {
  if (_specVerified) return;
  const projectTables = await db.prepare(`
    SELECT DISTINCT c.table_name AS t FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'project_id' AND tb.table_type = 'BASE TABLE'
  `).all();
  const fkChildren = await db.prepare(`
    SELECT DISTINCT tc.table_name AS t, ccu.table_name AS parent
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
  `).all();
  const missing = new Set();
  for (const { t } of projectTables) {
    if (!SPEC_BY_TABLE.has(t) && !EXCLUDED.has(t) && !/^security_audit_log/.test(t)) missing.add(t);
  }
  for (const { t, parent } of fkChildren) {
    if (SPEC_BY_TABLE.has(parent) && !SPEC_BY_TABLE.has(t) && !EXCLUDED.has(t)) missing.add(t);
  }
  if (missing.size) {
    throw new Error(`Save As is not aware of project table(s): ${[...missing].join(', ')}. ` +
      'Add them to TABLES (or EXCLUDED) in services/projectCopy.js.');
  }
  _specVerified = true;
}

// `t` = source row alias. Selects the rows of `spec` that belong to the source
// project (parent rows must already be in the map).
function ownerWhere(spec, params, srcProjectId) {
  const viaParent = ({ parent, col }) =>
    `t.${col} IN (SELECT old_id FROM _copy_map WHERE tbl = '${parent}')`;
  const parts = [];
  if (spec.owner === 'project') { parts.push('t.project_id = ?'); params.push(srcProjectId); }
  else parts.push(viaParent(spec.owner));
  if (spec.alsoOwnedBy) parts.push(viaParent(spec.alsoOwnedBy));
  return parts.join(' OR ');
}

// INSERT … SELECT returning only the row count. Wrapped in a CTE because the db
// layer appends `RETURNING id` to statements starting with INSERT (not every table
// has an id), and so copied rows aren't streamed back to Node.
async function bulkInsert(db, insertSql, params) {
  const r = await db.prepare(`WITH ins AS (${insertSql} RETURNING 1) SELECT count(*)::int AS n FROM ins`).get(...params);
  return r.n;
}

async function tableColumns(db, table) {
  const rows = await db.prepare(`
    SELECT column_name, column_default, is_generated
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ?
    ORDER BY ordinal_position
  `).all(table);
  if (!rows.length) throw new Error(`Table ${table} not found`);
  return rows;
}

// Copies every row owned by `srcProjectId` into `dstProjectId` (which must
// already exist). Must be called inside a transaction (db.transaction); the temp
// map is dropped at commit/rollback.
// Returns { rowsCopied, idMaps } — idMaps: { table: Map<oldId, newId> } for
// WORKING_SET_REF_TABLES.
async function copyProjectData(db, srcProjectId, dstProjectId, { newProjectName }) {
  await assertSpecCoversSchema(db);

  await db.prepare(`
    CREATE TEMP TABLE _copy_map (
      tbl text NOT NULL, old_id bigint NOT NULL, new_id bigint NOT NULL,
      PRIMARY KEY (tbl, old_id)
    ) ON COMMIT DROP
  `).run();

  // Phase 1 — allocate a new id for every owned row, from the table's own sequence.
  const columnsByTable = new Map();
  for (const spec of TABLES) {
    const cols = await tableColumns(db, spec.table);
    columnsByTable.set(spec.table, cols);
    if (spec.noId) continue;
    const idCol = cols.find(c => c.column_name === 'id');
    if (!idCol?.column_default || !/^nextval\(/i.test(idCol.column_default)) {
      throw new Error(`Table ${spec.table} has no sequence-backed id column`);
    }
    const params = [];
    const where = ownerWhere(spec, params, srcProjectId);
    await bulkInsert(db, `
      INSERT INTO _copy_map (tbl, old_id, new_id)
      SELECT '${spec.table}', t.id, ${idCol.column_default}
      FROM ${spec.table} t WHERE ${where}
      ORDER BY t.id`, params);
  }

  // Phase 2 — insert the copies, parents before children (declared FKs).
  const rowsCopied = {};
  for (const spec of TABLES) {
    const params = [];
    const p = (value) => { params.push(value); return '?'; };
    const insertCols = [];
    const selectExprs = [];
    for (const c of columnsByTable.get(spec.table)) {
      const col = c.column_name;
      if (c.is_generated === 'ALWAYS') continue;
      let expr;
      if (col === 'id') expr = 'm.new_id';
      else if (col === 'project_id') expr = p(dstProjectId);
      else if (spec.rename?.[col]) expr = spec.rename[col](() => p(newProjectName));
      else {
        const refTable = spec.refs?.[col]
          || (typeof spec.owner === 'object' && spec.owner.col === col ? spec.owner.parent : null)
          || (spec.alsoOwnedBy?.col === col ? spec.alsoOwnedBy.parent : null);
        // A reference to a copied row is swapped for the copy's id. One that
        // already dangles in the source (target row deleted long ago — no row with
        // that id exists anywhere) is kept as is: it dangles in the copy too. One
        // that points at a live row outside the project becomes NULL rather than
        // linking the copy to another project's data.
        expr = refTable
          ? `COALESCE(
               (SELECT r.new_id FROM _copy_map r WHERE r.tbl = '${refTable}' AND r.old_id = t.${col}),
               CASE WHEN NOT EXISTS (SELECT 1 FROM ${refTable} z WHERE z.id = t.${col}) THEN t.${col} END)`
          : `t.${col}`;
      }
      insertCols.push(`"${col}"`);
      selectExprs.push(expr);
    }
    // Placeholders are bound in text order: SELECT-list params above, then WHERE's.
    const from = spec.noId
      ? `FROM ${spec.table} t WHERE ${ownerWhere(spec, params, srcProjectId)}`
      : `FROM ${spec.table} t JOIN _copy_map m ON m.tbl = '${spec.table}' AND m.old_id = t.id`;
    rowsCopied[spec.table] = await bulkInsert(db, `
      INSERT INTO ${spec.table} (${insertCols.join(', ')})
      SELECT ${selectExprs.join(', ')} ${from}`, params);
  }

  const idMaps = Object.fromEntries(WORKING_SET_REF_TABLES.map(t => [t, new Map()]));
  // (an array param would be spread by the db layer's params.flat(), hence IN (?,?,?))
  const mapRows = await db.prepare(
    `SELECT tbl, old_id, new_id FROM _copy_map WHERE tbl IN (${WORKING_SET_REF_TABLES.map(() => '?').join(', ')})`
  ).all(...WORKING_SET_REF_TABLES);
  for (const r of mapRows) idMaps[r.tbl].set(Number(r.old_id), Number(r.new_id));

  return { rowsCopied, idMaps };
}

module.exports = { copyProjectData, assertSpecCoversSchema, TABLES, EXCLUDED };
