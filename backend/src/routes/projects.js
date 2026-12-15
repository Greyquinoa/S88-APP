// src/routes/projects.js — Saved instance sets ("Projects")
'use strict';
const express = require('express');
const multer  = require('multer');
const { getDb } = require('../db');
const { parsePcs7Config } = require('../pcs7ConfigParser');
const { newBatchId } = require('../services/auditLog');
const {
  INSTANCE_ENTITY_TYPE,
  buildInstanceLookups, folderPath, auditInstanceCreate, auditInstanceDelete, auditInstanceUpdate,
} = require('../services/instanceAudit');

const { authorize } = require('../auth/access');
const { copyProjectData } = require('../services/projectCopy');
const { audit } = require('../auth/audit');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

const router = express.Router();

// Replace the stored per-device hardware IDs for one user project. A PCS7 config
// upload covers the whole user project, so its device list is authoritative:
// delete-then-insert keeps removed controllers from lingering.
async function replaceConfigDevices(db, projectId, userProject, devices) {
  await db.prepare(
    'DELETE FROM project_config_devices WHERE project_id = ? AND user_project = ?'
  ).run(projectId, userProject);

  for (const d of devices || []) {
    await db.prepare(`
      INSERT INTO project_config_devices
        (project_id, user_project, device_name, device_id, cpu_id, rack_id, iotag_id, sort_order, updated_at)
      VALUES (?,?,?,?,?,?,?,?,NOW())
    `).run(
      projectId, userProject,
      d.device_name || null, d.device_id || null, d.cpu_id || null,
      d.rack_id || null, d.iotag_id || null, d.sort_order ?? 0,
    );
  }
}

// ── GET /api/projects ─────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const rows = await db.prepare(`
      SELECT
        p.id, p.name, p.comment, p.created_at, p.updated_at, p.owner_id,
        (SELECT u.email FROM users u WHERE u.id = p.owner_id) AS owner_email,
        (SELECT COUNT(*) FROM project_instances pi
          JOIN lib_cm_types lct ON lct.name = pi.cm_type AND lct.project_id = pi.project_id
          WHERE pi.project_id = p.id AND (lct.cm_type = 'ControlModule' OR lct.cm_type = '')) AS cm_count,
        (SELECT COUNT(*) FROM project_instances pi
          JOIN lib_cm_types lct ON lct.name = pi.cm_type AND lct.project_id = pi.project_id
          WHERE pi.project_id = p.id AND lct.cm_type = 'EquipmentModule') AS em_count,
        (SELECT COUNT(*) FROM project_instances pi
          JOIN lib_cm_types lct ON lct.name = pi.cm_type AND lct.project_id = pi.project_id
          WHERE pi.project_id = p.id AND lct.cm_type = 'EquipmentPhase') AS eph_count
      FROM projects p
      WHERE p.deleted_at IS NULL
        AND (?::boolean OR p.owner_id = ?::uuid
             OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?::uuid))
      ORDER BY LOWER(p.name) ASC
    `).all(
      // Users see the projects they own or were given access to. Every admin sees
      // every live project by default (owner_email is returned so the UI can show it).
      req.user.role === 'admin', req.user.id, req.user.id,
    );
    res.json(rows.map(r => ({
      ...r,
      cm_count: Number(r.cm_count),
      em_count: Number(r.em_count),
      eph_count: Number(r.eph_count),
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/projects/:id ─────────────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    const db = getDb();
    const project = await db.prepare(`SELECT * FROM projects WHERE id = ?`).get(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const instanceRows = await db.prepare(`
      SELECT cm_type, instance_name, sampling_time, user_project, hw_controller_id, folder_id, role_assignments,
             composite_group_id, composite_id, member_idx, source, connections
      FROM project_instances
      WHERE project_id = ?
      ORDER BY sort_order, id
    `).all(req.params.id);
    const instances = instanceRows.map(r => ({
      ...r,
      role_assignments: r.role_assignments ? JSON.parse(r.role_assignments) : {},
      connections: r.connections ? JSON.parse(r.connections) : [],
    }));

    const cmtProfileRows = await db.prepare(`
      SELECT cm_type, enabled_blocks
      FROM project_cmt_profiles
      WHERE project_id = ?
    `).all(req.params.id);
    const cmtProfiles = cmtProfileRows.map(r => ({
      cmType:        r.cm_type,
      enabledBlocks: JSON.parse(r.enabled_blocks || '[]'),
    }));

    const userProjectRows = await db.prepare(`
      SELECT name FROM project_user_projects
      WHERE project_id = ?
      ORDER BY sort_order, id
    `).all(req.params.id);
    const userProjects = userProjectRows.map(r => r.name);

    const hierarchy = await db.prepare(`
      SELECT id, parent_id, name, s88_type, sort_order
      FROM project_hierarchy_folders
      WHERE project_id = ?
      ORDER BY sort_order, id
    `).all(req.params.id);

    res.json({ ...project, instances, cmtProfiles, userProjects, hierarchy });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Audit the instance delta for one project save.
//
// The save endpoint wipes and reinserts every instance, so "what changed" can only
// be recovered by diffing the pre-wipe snapshot against the incoming payload, keyed
// by instance_name. Three outcomes: gone from the payload (DELETE), new to it
// (CREATE), present in both with a tracked field different (UPDATE). A save that
// changes nothing — autosave, the pre-save inside "Generate Connections" — produces
// no entries at all, which is what keeps this from flooding the log.
//
// Runs inside the caller's transaction.
async function auditInstanceSave(db, projectId, priorByName, nextByName, priorFolderNames) {
  const created = [...nextByName.keys()].filter(n => !priorByName.has(n));
  const deleted = [...priorByName.keys()].filter(n => !nextByName.has(n));
  const common  = [...nextByName.keys()].filter(n => priorByName.has(n));
  if (!created.length && !deleted.length && !common.length) return;

  const lookups = await buildInstanceLookups(db, projectId);
  // Folders are rewritten by this same save; merge the pre-wipe names in for ids
  // the new table no longer has, so a removed folder still renders as a name.
  const folderLookup = lookups['project_instances.folder_id'];
  for (const [id, name] of priorFolderNames) {
    if (!folderLookup.has(id)) folderLookup.set(id, name);
  }

  // One batch id for the whole save, so a multi-row edit reads as one operation.
  const batchId = newBatchId();
  const opts = { batchId, source: 'ui', location: 'Instances > Grid' };

  for (const name of deleted) {
    await auditInstanceDelete(db, { projectId, instance: priorByName.get(name), ...opts });
  }
  for (const name of created) {
    await auditInstanceCreate(db, { projectId, instance: nextByName.get(name), ...opts });
  }
  for (const name of common) {
    await auditInstanceUpdate(db, {
      projectId,
      prior: priorByName.get(name),
      next:  nextByName.get(name),
      lookups,
      ...opts,
    });
  }
}

// Replace a project's working set — user projects, hierarchy folders, instances
// (incl. IO `connections`) and CM-type block profiles — with `payload`, the shape
// the client's saveProjectNow() sends. Shared by POST /api/projects (save) and
// POST /api/projects/save-as. Runs inside the caller's transaction.
// Returns folderIdMap (client folder id → DB id).
async function writeWorkingSet(db, projectId, payload) {
const { instances = [], cmtProfiles = [], userProjects = [], hierarchy = [] } = payload;
  // Reconciliation state is owned by the server (set by IO import / unit type
  // expansion, and by manual accept), never round-tripped through the client.
  // This endpoint wipes and reinserts every instance, so snapshot that state by
  // instance name and restore it below — otherwise any save (autosave, "Generate
  // Connections") silently resets every row to not-imported/not-generated.
  // The audited columns ride along on this same snapshot: it is taken before the
  // wipe below and keyed by instance_name, which is the only identity that
  // survives a save, so it doubles as the "before" side of the audit diff.
  const priorRecon = new Map(
    (await db.prepare(`
      SELECT id, instance_name, cm_type, sampling_time, user_project,
             hw_controller_id, folder_id,
             is_imported, is_generated, reconciliation_status,
             accepted_at, accepted_by, last_reconciled_at
      FROM project_instances WHERE project_id = ?
    `).all(projectId)).map(r => [r.instance_name, r])
  );

  // Full folder paths as they stand before the folder table is rewritten, so a
  // diff that moves an instance out of a since-deleted folder can still name
  // where it was — as a path ("ProcessCell/Unit/CM"), not just a bare name that
  // may exist under several parents.
  const priorFolderRows = await db.prepare(
    `SELECT id, parent_id, name FROM project_hierarchy_folders WHERE project_id = ?`
  ).all(projectId);
  const priorFoldersById = new Map(priorFolderRows.map(f => [f.id, f]));
  const priorFolderNames = new Map(
    priorFolderRows.map(f => [f.id, folderPath(f.id, priorFoldersById) || f.name])
  );

  await db.prepare(`DELETE FROM project_instances         WHERE project_id = ?`).run(projectId);
  await db.prepare(`DELETE FROM project_cmt_profiles      WHERE project_id = ?`).run(projectId);
  await db.prepare(`DELETE FROM project_user_projects     WHERE project_id = ?`).run(projectId);
  await db.prepare(`DELETE FROM project_hierarchy_folders WHERE project_id = ?`).run(projectId);

  const insUp = db.prepare(`
    INSERT INTO project_user_projects (project_id, name, sort_order)
    VALUES (?,?,?)
  `);
  for (let idx = 0; idx < userProjects.length; idx++) {
    await insUp.run(projectId, userProjects[idx], idx);
  }

  // Hierarchy: client sends rows pre-ordered (parents before children) with
  // clientId / parentClientId. clientIds prefixed "db" carry their existing
  // DB id (preserved across saves so the client doesn't have to re-map after
  // every auto-save). Others (new rows, "cf…") get a fresh autoincrement.
  const insFolderKeep = db.prepare(`
    INSERT INTO project_hierarchy_folders (id, project_id, parent_id, name, s88_type, sort_order)
    VALUES (?,?,?,?,?,?)
  `);
  const insFolderNew = db.prepare(`
    INSERT INTO project_hierarchy_folders (project_id, parent_id, name, s88_type, sort_order)
    VALUES (?,?,?,?,?)
  `);
  const folderIdMap = {}; // clientId -> dbId
  for (let idx = 0; idx < hierarchy.length; idx++) {
    const f = hierarchy[idx];
    const parentDbId = f.parentClientId != null ? folderIdMap[f.parentClientId] ?? null : null;
    const keepId = typeof f.clientId === 'string' && f.clientId.startsWith('db')
      ? Number(f.clientId.slice(2)) : null;
    let dbId;
    if (keepId != null && Number.isFinite(keepId)) {
      await insFolderKeep.run(keepId, projectId, parentDbId, f.name, f.s88_type || null, f.sort_order ?? idx);
      dbId = keepId;
    } else {
      const r = await insFolderNew.run(projectId, parentDbId, f.name, f.s88_type || null, f.sort_order ?? idx);
      dbId = r.lastInsertRowid;
    }
    folderIdMap[f.clientId] = dbId;
  }

  const insInst = db.prepare(`
    INSERT INTO project_instances (project_id, cm_type, instance_name, sampling_time, user_project, hw_controller_id, folder_id, role_assignments, sort_order, composite_group_id, composite_id, member_idx, source, connections,
      is_imported, is_generated, reconciliation_status, accepted_at, accepted_by, last_reconciled_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  // The "after" side of the audit diff, keyed by name, with folder_client_id
  // already resolved to a real folder id so the two sides are comparable.
  const nextByName = new Map();

  for (let idx = 0; idx < instances.length; idx++) {
    const i = instances[idx];
    const folderDbId = i.folder_client_id != null ? folderIdMap[i.folder_client_id] ?? null : null;
    // Carry forward reconciliation state for a row that already existed under
    // this name; a genuinely new instance starts unreconciled.
    const rec = priorRecon.get(i.instance_name);
    await insInst.run(projectId, i.cm_type, i.instance_name, i.sampling_time || '1000',
      i.user_project || null, i.hw_controller_id ?? null, folderDbId,
      JSON.stringify(i.role_assignments || {}), idx,
      i.composite_group_id ?? null, i.composite_id ?? null, i.member_idx ?? null,
      i.source || 'manual', JSON.stringify(i.connections || []),
      rec?.is_imported ?? false, rec?.is_generated ?? false,
      rec?.reconciliation_status ?? 'PENDING',
      rec?.accepted_at ?? null, rec?.accepted_by ?? null, rec?.last_reconciled_at ?? null);

    nextByName.set(i.instance_name, {
      instance_name:    i.instance_name,
      cm_type:          i.cm_type,
      sampling_time:    i.sampling_time || '1000',
      user_project:     i.user_project || null,
      hw_controller_id: i.hw_controller_id ?? null,
      folder_id:        folderDbId,
    });
  }

  await auditInstanceSave(db, projectId, priorRecon, nextByName, priorFolderNames);

  const insProf = db.prepare(`
    INSERT INTO project_cmt_profiles (project_id, cm_type, enabled_blocks)
    VALUES (?,?,?)
  `);
  for (const p of cmtProfiles) {
    await insProf.run(projectId, p.cmType, JSON.stringify(p.enabledBlocks || []));
  }

  return folderIdMap;
}

// ── POST /api/projects ────────────────────────────────────────────────────────
// Body: { name, comment, instances: [{cm_type, instance_name, sampling_time}],
//         cmtProfiles: [{cmType, enabledBlocks: [...]}] }
// Upserts by name — existing project with same name is replaced.
router.post('/', async (req, res) => {
  try {
    const { name, comment } = req.body;
    if (!name) return res.status(400).json({ error: 'name required' });

    const db = getDb();

    // This endpoint is an upsert by name, so it is an ownership boundary: a user
    // may only overwrite a project they own (admins may overwrite any, audited).
    const existing = await db.prepare(`SELECT id, owner_id, deleted_at,
      EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = projects.id AND pm.user_id = ?::uuid) AS is_member FROM projects WHERE name = ?`).get(req.user.id, name);
    if (existing) {
      if (authorize(req.user, existing) !== 'allow') {
        return res.status(409).json({ error: 'A project with this name already exists.' });
      }
      if (req.user.role === 'admin' && existing.owner_id !== req.user.id) {
        await audit(req, { action: 'admin.project.modify', targetType: 'project', targetId: existing.id,
                           details: { owner_id: existing.owner_id, method: 'POST', path: '/api/projects' } });
      }
    }

    const save = db.transaction(async () => {
      // owner_id is set on first insert only; later saves never change ownership.
      await db.prepare(`
        INSERT INTO projects (name, comment, owner_id)
        VALUES (?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          comment = excluded.comment,
          updated_at = NOW()
      `).run(name, comment || '', req.user.id);

      const row = await db.prepare(`SELECT id FROM projects WHERE name = ?`).get(name);
      const projectId = row.id;

      const folderIdMap = await writeWorkingSet(db, projectId, req.body);
      return { projectId, folderIdMap };
    });

    const { projectId, folderIdMap } = await save();
    res.json({ id: projectId, name, folderIdMap });
  } catch (err) {
    console.error('[Projects] Save error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Project names for Save As. Kept filesystem-safe because project names end up in
// exported file names. Mirrored in the frontend (validateProjectName in App.jsx).
const PROJECT_NAME_MAX = 100;
// eslint-disable-next-line no-control-regex
const PROJECT_NAME_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/;
function validateProjectName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) return { error: 'Project name is required.' };
  if (name.length > PROJECT_NAME_MAX) return { error: `Project name must be at most ${PROJECT_NAME_MAX} characters.` };
  if (PROJECT_NAME_FORBIDDEN.test(name)) return { error: 'Project name cannot contain \\ / : * ? " < > | or control characters.' };
  return { name };
}

// Translate the client's working set from source-project ids to the copy's ids.
// The unsaved working set references folders ("db<id>"), controllers and
// composites by the SOURCE project's DB ids; writeWorkingSet would otherwise
// re-insert folders under the source's primary keys.
function remapWorkingSet(ws, idMaps) {
  const folders = idMaps?.project_hierarchy_folders || new Map();
  const ctrls   = idMaps?.hw_controllers || new Map();
  const comps   = idMaps?.composite_cm_types || new Map();
  const folder = (cid) => {
    if (typeof cid !== 'string' || !cid.startsWith('db')) return cid ?? null;
    const mapped = folders.get(Number(cid.slice(2)));
    // A "db" id we didn't copy (e.g. already gone server-side) must not be kept
    // as an explicit primary key — demote it to a client-only id so it's inserted fresh.
    return mapped != null ? `db${mapped}` : `x${cid}`;
  };
  const viaMap = (map, v) => (v == null || v === '' ? null : map.get(Number(v)) ?? null);
  return {
    ...ws,
    hierarchy: (ws.hierarchy || []).map(f => ({
      ...f, clientId: folder(f.clientId), parentClientId: folder(f.parentClientId),
    })),
    instances: (ws.instances || []).map(i => ({
      ...i,
      folder_client_id: folder(i.folder_client_id),
      hw_controller_id: viaMap(ctrls, i.hw_controller_id),
      composite_id:     viaMap(comps, i.composite_id),
    })),
  };
}

// ── POST /api/projects/save-as ────────────────────────────────────────────────
// Body: { sourceProjectId | null, name, overwrite?, workingSet }
//   sourceProjectId — project to copy (null for a project that was never saved:
//                     then only the working set is written).
//   workingSet      — same shape as the POST /api/projects body; the client's
//                     current (possibly unsaved) state. It is written to the COPY;
//                     the source project is never modified.
//   overwrite       — replace an existing project of that name. The existing one
//                     is moved to the trash (admin-restorable), not destroyed.
// Errors (409 unless noted) carry a `code`:
//   NAME_EXISTS  — a project you can replace has that name; resend with overwrite
//   NAME_TAKEN   — the name belongs to someone else's project; pick another
//   SAME_PROJECT — the name is the source project's own name
//   INVALID_NAME (400), NOT_FOUND (404)
// Everything runs in one transaction: on any failure nothing is written.
router.post('/save-as', async (req, res) => {
  const { sourceProjectId = null, overwrite = false, workingSet = null } = req.body || {};
  const { name, error: nameError } = validateProjectName(req.body?.name);
  if (nameError) return res.status(400).json({ error: nameError, code: 'INVALID_NAME' });

  const db = getDb();
  const projectRow = (where, ...params) => db.prepare(`SELECT id, name, comment, owner_id, deleted_at,
      EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = projects.id AND pm.user_id = ?::uuid) AS is_member
    FROM projects WHERE ${where}`).get(req.user.id, ...params);

  class SaveAsError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  }

  try {
    const run = db.transaction(async () => {
      let source = null;
      if (sourceProjectId != null) {
        // accessGuard already authorised the id; re-check here for admins with an
        // unparsable id and for a project deleted since the dialog opened.
        source = await projectRow('id = ?', Number(sourceProjectId) || 0);
        if (authorize(req.user, source) !== 'allow' || source.deleted_at) {
          throw new SaveAsError(404, 'NOT_FOUND', 'The project to copy no longer exists or you no longer have access to it.');
        }
      }

      let overwrittenId = null;
      const clash = await projectRow('name = ?', name);
      if (clash) {
        if (source && clash.id === source.id) {
          throw new SaveAsError(409, 'SAME_PROJECT', `'${name}' is the current project's name. Choose a different name.`);
        }
        if (clash.deleted_at) {
          // A trashed project still holds the (globally unique) name. Free it by
          // renaming the trashed one — it stays in the trash and is still restorable.
          await db.prepare(`UPDATE projects SET name = name || ' (deleted #' || id || ')' WHERE id = ?`).run(clash.id);
        } else if (authorize(req.user, clash) !== 'allow') {
          throw new SaveAsError(409, 'NAME_TAKEN', `A project named '${name}' already exists and belongs to another user. Choose a different name.`);
        } else if (!overwrite) {
          throw new SaveAsError(409, 'NAME_EXISTS', `A project named '${name}' already exists.`);
        } else {
          // Overwrite = move the existing project to the trash under a freed name.
          await db.prepare(`
            UPDATE projects SET deleted_at = NOW(), deleted_by = ?,
                   name = name || ' (overwritten #' || id || ')'
            WHERE id = ?
          `).run(req.user.id, clash.id);
          overwrittenId = clash.id;
        }
      }

      const ins = await db.prepare(
        `INSERT INTO projects (name, comment, owner_id) VALUES (?, ?, ?)`
      ).run(name, source?.comment || workingSet?.comment || '', req.user.id);
      const projectId = ins.lastInsertRowid;

      let rowsCopied = {};
      let idMaps = null;
      if (source) ({ rowsCopied, idMaps } = await copyProjectData(db, source.id, projectId, { newProjectName: name }));

      let folderIdMap = {};
      if (workingSet) {
        folderIdMap = await writeWorkingSet(db, projectId, source ? remapWorkingSet(workingSet, idMaps) : workingSet);
      }

      const totalRows = Object.values(rowsCopied).reduce((a, b) => a + b, 0);
      return { projectId, sourceId: source?.id ?? null, overwrittenId, folderIdMap, totalRows };
    });

    const { projectId, sourceId, overwrittenId, folderIdMap, totalRows } = await run();
    // Audited after commit: a failed audit insert inside the transaction would
    // abort the whole save even though audit() catches the JS error.
    if (overwrittenId) {
      await audit(req, { action: 'project.delete', targetType: 'project', targetId: overwrittenId,
                         details: { reason: 'overwritten by save-as', replaced_by: projectId } });
    }
    await audit(req, { action: 'project.save_as', targetType: 'project', targetId: projectId,
                       details: { source_id: sourceId, name, overwritten_id: overwrittenId, rows_copied: totalRows } });
    res.json({ id: projectId, name, overwrittenId, folderIdMap });
  } catch (err) {
    if (err instanceof SaveAsError) return res.status(err.status).json({ error: err.message, code: err.code });
    // Lost a race with another save of the same name between our check and insert.
    if (err.code === '23505' && /projects_name_key/.test(err.constraint || err.message)) {
      return res.status(409).json({ error: `A project named '${name}' already exists.`, code: 'NAME_EXISTS' });
    }
    console.error('[Projects] Save As error:', err.message);
    res.status(500).json({ error: `Could not save the copy: ${err.message}. Nothing was written.` });
  }
});

// ── GET /api/projects/:id/pcs7-config ────────────────────────────────────────
router.get('/:id/pcs7-config', async (req, res) => {
  try {
    const db  = getDb();
    const row = await db.prepare('SELECT * FROM project_config WHERE project_id = ?').get(req.params.id);
    res.json(row || null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /api/projects/:id/pcs7-config — save manually-edited fields ──────────
router.put('/:id/pcs7-config', async (req, res) => {
  try {
    const db  = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const {
      project_name, project_id_val, device_name, device_id, cpu_id,
      process_cell, process_cell_id,
      export_user, unit_author,
    } = req.body || {};
    await db.prepare(`
      INSERT INTO project_config
        (project_id, project_name, project_id_val, device_name, device_id, cpu_id,
         process_cell, process_cell_id, export_user, unit_author, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,NOW())
      ON CONFLICT(project_id) DO UPDATE SET
        project_name     = excluded.project_name,
        project_id_val   = excluded.project_id_val,
        device_name      = excluded.device_name,
        device_id        = excluded.device_id,
        cpu_id           = excluded.cpu_id,
        process_cell     = excluded.process_cell,
        process_cell_id  = excluded.process_cell_id,
        export_user      = excluded.export_user,
        unit_author      = excluded.unit_author,
        updated_at       = NOW()
    `).run(
      req.params.id,
      project_name || '', project_id_val || '', device_name || '', device_id || '', cpu_id || '',
      process_cell || '', process_cell_id || '',
      export_user || '', unit_author || '',
    );
    const saved = await db.prepare('SELECT * FROM project_config WHERE project_id = ?').get(req.params.id);
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/projects/:id/pcs7-config/parse-xml — upload + parse SimaticML ──
router.post('/:id/pcs7-config/parse-xml', upload.single('pcs7xml'), async (req, res) => {
  try {
    const db   = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name: pcs7xml)' });

    const { config, missing } = await parsePcs7Config(req.file.buffer);

    // Upsert into project_config
    await db.prepare(`
      INSERT INTO project_config
        (project_id, project_name, project_id_val, device_name, device_id, cpu_id,
         process_cell, process_cell_id, export_user, unit_author, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,NOW())
      ON CONFLICT(project_id) DO UPDATE SET
        project_name     = excluded.project_name,
        project_id_val   = excluded.project_id_val,
        device_name      = excluded.device_name,
        device_id        = excluded.device_id,
        cpu_id           = excluded.cpu_id,
        process_cell     = excluded.process_cell,
        process_cell_id  = excluded.process_cell_id,
        export_user      = excluded.export_user,
        unit_author      = excluded.unit_author,
        updated_at       = NOW()
    `).run(
      req.params.id,
      config.project_name, config.project_id_val, config.device_name, config.device_id, config.cpu_id,
      config.process_cell, config.process_cell_id,
      config.export_user, config.unit_author,
    );

    const saved = await db.prepare('SELECT * FROM project_config WHERE project_id = ?').get(req.params.id);
    res.json({ config: saved, missing });
  } catch (err) {
    console.error('[Projects] pcs7-config parse error:', err.message);
    res.status(err.name === 'UnsafeXmlError' ? 400 : 500).json({ error: err.message });
  }
});

// ── GET /api/projects/:id/user-projects/:userProjectName/pcs7-config ────────
router.get('/:id/user-projects/:userProjectName/pcs7-config', async (req, res) => {
  try {
    const db = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });

    const row = await db.prepare(
      'SELECT * FROM project_config WHERE project_id = ? AND user_project = ?'
    ).get(req.params.id, req.params.userProjectName);
    if (!row) return res.json(null);

    // Attach the per-device IDs (AS01, AS02, …) parsed from this user project's export.
    row.devices = await db.prepare(
      'SELECT * FROM project_config_devices WHERE project_id = ? AND user_project = ? ORDER BY sort_order'
    ).all(req.params.id, req.params.userProjectName);
    res.json(row);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/projects/:id/user-projects/:userProjectName/pcs7-config/devices
// Manually add one controller row (no XML upload needed).
router.post('/:id/user-projects/:userProjectName/pcs7-config/devices', async (req, res) => {
  try {
    const db = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });

    const { device_name, device_id, cpu_id, rack_id, iotag_id } = req.body || {};
    if (!device_name || !device_name.trim()) {
      return res.status(400).json({ error: 'device_name is required' });
    }

    const nextSort = await db.prepare(
      'SELECT COALESCE(MAX(sort_order) + 1, 0) AS next FROM project_config_devices WHERE project_id = ? AND user_project = ?'
    ).get(req.params.id, req.params.userProjectName);

    await db.prepare(`
      INSERT INTO project_config_devices
        (project_id, user_project, device_name, device_id, cpu_id, rack_id, iotag_id, sort_order, updated_at)
      VALUES (?,?,?,?,?,?,?,?,NOW())
    `).run(
      req.params.id, req.params.userProjectName,
      device_name.trim(), device_id || null, cpu_id || null, rack_id || null, iotag_id || null,
      nextSort?.next ?? 0,
    );

    const devices = await db.prepare(
      'SELECT * FROM project_config_devices WHERE project_id = ? AND user_project = ? ORDER BY sort_order'
    ).all(req.params.id, req.params.userProjectName);
    res.json({ devices });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /api/projects/:id/user-projects/:userProjectName/pcs7-config/devices/:deviceId
// Edit one controller row's fields.
router.put('/:id/user-projects/:userProjectName/pcs7-config/devices/:deviceId', async (req, res) => {
  try {
    const db = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });

    const existing = await db.prepare(
      'SELECT id FROM project_config_devices WHERE id = ? AND project_id = ? AND user_project = ?'
    ).get(req.params.deviceId, req.params.id, req.params.userProjectName);
    if (!existing) return res.status(404).json({ error: 'Controller not found' });

    const { device_name, device_id, cpu_id, rack_id, iotag_id } = req.body || {};
    if (!device_name || !device_name.trim()) {
      return res.status(400).json({ error: 'device_name is required' });
    }

    await db.prepare(`
      UPDATE project_config_devices
      SET device_name = ?, device_id = ?, cpu_id = ?, rack_id = ?, iotag_id = ?, updated_at = NOW()
      WHERE id = ?
    `).run(device_name.trim(), device_id || null, cpu_id || null, rack_id || null, iotag_id || null, req.params.deviceId);

    const devices = await db.prepare(
      'SELECT * FROM project_config_devices WHERE project_id = ? AND user_project = ? ORDER BY sort_order'
    ).all(req.params.id, req.params.userProjectName);
    res.json({ devices });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── DELETE /api/projects/:id/user-projects/:userProjectName/pcs7-config/devices/:deviceId
router.delete('/:id/user-projects/:userProjectName/pcs7-config/devices/:deviceId', async (req, res) => {
  try {
    const db = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });

    const existing = await db.prepare(
      'SELECT id FROM project_config_devices WHERE id = ? AND project_id = ? AND user_project = ?'
    ).get(req.params.deviceId, req.params.id, req.params.userProjectName);
    if (!existing) return res.status(404).json({ error: 'Controller not found' });

    await db.prepare('DELETE FROM project_config_devices WHERE id = ?').run(req.params.deviceId);

    const devices = await db.prepare(
      'SELECT * FROM project_config_devices WHERE project_id = ? AND user_project = ? ORDER BY sort_order'
    ).all(req.params.id, req.params.userProjectName);
    res.json({ devices });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── PUT /api/projects/:id/user-projects/:userProjectName/pcs7-config ────────
router.put('/:id/user-projects/:userProjectName/pcs7-config', async (req, res) => {
  try {
    const db = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });

    const {
      project_name, project_id_val, device_name, device_id, cpu_id,
      process_cell, process_cell_id,
      export_user, unit_author,
    } = req.body || {};

    await db.prepare(`
      INSERT INTO project_config
        (project_id, user_project, project_name, project_id_val, device_name, device_id, cpu_id,
         process_cell, process_cell_id, export_user, unit_author, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,NOW())
      ON CONFLICT(project_id, user_project) DO UPDATE SET
        project_name     = excluded.project_name,
        project_id_val   = excluded.project_id_val,
        device_name      = excluded.device_name,
        device_id        = excluded.device_id,
        cpu_id           = excluded.cpu_id,
        process_cell     = excluded.process_cell,
        process_cell_id  = excluded.process_cell_id,
        export_user      = excluded.export_user,
        unit_author      = excluded.unit_author,
        updated_at       = NOW()
    `).run(
      req.params.id, req.params.userProjectName,
      project_name || '', project_id_val || '', device_name || '', device_id || '', cpu_id || '',
      process_cell || '', process_cell_id || '',
      export_user || '', unit_author || '',
    );

    const saved = await db.prepare(
      'SELECT * FROM project_config WHERE project_id = ? AND user_project = ?'
    ).get(req.params.id, req.params.userProjectName);
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/projects/:id/user-projects/:userProjectName/pcs7-config/parse-xml
router.post('/:id/user-projects/:userProjectName/pcs7-config/parse-xml', upload.single('pcs7xml'), async (req, res) => {
  try {
    const db = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name: pcs7xml)' });

    const { config, devices, missing } = await parsePcs7Config(req.file.buffer);
    const extractedName = config.project_name;
    const requestedName = req.params.userProjectName;

    // Check if extracted name matches requested name
    const warning = extractedName && extractedName !== requestedName;

    // Return response with potential warning
    const response = {
      config,
      devices,
      missing,
      warning: warning ? true : false,
    };

    if (warning) {
      response.extractedName = extractedName;
      response.requestedName = requestedName;
      // Don't auto-save if there's a mismatch; let client decide
      return res.json(response);
    }

    // No warning: save the config under the requested user project name
    const targetUserProject = extractedName || requestedName;
    await db.prepare(`
      INSERT INTO project_config
        (project_id, user_project, project_name, project_id_val, device_name, device_id, cpu_id,
         process_cell, process_cell_id, export_user, unit_author, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,NOW())
      ON CONFLICT(project_id, user_project) DO UPDATE SET
        project_name     = excluded.project_name,
        project_id_val   = excluded.project_id_val,
        device_name      = excluded.device_name,
        device_id        = excluded.device_id,
        cpu_id           = excluded.cpu_id,
        process_cell     = excluded.process_cell,
        process_cell_id  = excluded.process_cell_id,
        export_user      = excluded.export_user,
        unit_author      = excluded.unit_author,
        updated_at       = NOW()
    `).run(
      req.params.id, targetUserProject,
      config.project_name, config.project_id_val, config.device_name, config.device_id, config.cpu_id,
      config.process_cell, config.process_cell_id,
      config.export_user, config.unit_author,
    );

    await replaceConfigDevices(db, req.params.id, targetUserProject, devices);

    const saved = await db.prepare(
      'SELECT * FROM project_config WHERE project_id = ? AND user_project = ?'
    ).get(req.params.id, targetUserProject);

    response.config = saved;
    response.devices = await db.prepare(
      'SELECT * FROM project_config_devices WHERE project_id = ? AND user_project = ? ORDER BY sort_order'
    ).all(req.params.id, targetUserProject);
    res.json(response);
  } catch (err) {
    console.error('[Projects] user-project pcs7-config parse error:', err.message);
    res.status(err.name === 'UnsafeXmlError' ? 400 : 500).json({ error: err.message });
  }
});

// ── POST /api/projects/:id/user-projects/:userProjectName/pcs7-config/save-with-warning
// Endpoint to confirm and save config after warning (mismatched project name)
router.post('/:id/user-projects/:userProjectName/pcs7-config/save-with-warning', async (req, res) => {
  try {
    const db = getDb();
    const proj = await db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });

    const {
      config, devices, targetUserProject,
    } = req.body || {};

    if (!config) return res.status(400).json({ error: 'config required in body' });

    const target = targetUserProject || req.params.userProjectName;

    await db.prepare(`
      INSERT INTO project_config
        (project_id, user_project, project_name, project_id_val, device_name, device_id, cpu_id,
         process_cell, process_cell_id, export_user, unit_author, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,NOW())
      ON CONFLICT(project_id, user_project) DO UPDATE SET
        project_name     = excluded.project_name,
        project_id_val   = excluded.project_id_val,
        device_name      = excluded.device_name,
        device_id        = excluded.device_id,
        cpu_id           = excluded.cpu_id,
        process_cell     = excluded.process_cell,
        process_cell_id  = excluded.process_cell_id,
        export_user      = excluded.export_user,
        unit_author      = excluded.unit_author,
        updated_at       = NOW()
    `).run(
      req.params.id, target,
      config.project_name, config.project_id_val, config.device_name, config.device_id, config.cpu_id,
      config.process_cell, config.process_cell_id,
      config.export_user, config.unit_author,
    );

    await replaceConfigDevices(db, req.params.id, target, devices);

    const saved = await db.prepare(
      'SELECT * FROM project_config WHERE project_id = ? AND user_project = ?'
    ).get(req.params.id, target);
    const savedDevices = await db.prepare(
      'SELECT * FROM project_config_devices WHERE project_id = ? AND user_project = ? ORDER BY sort_order'
    ).all(req.params.id, target);

    res.json({ config: saved, devices: savedDevices, success: true });
  } catch (err) {
    console.error('[Projects] save-with-warning error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── Soft delete ────────────────────────────────────────────────────────────────
// DELETE only marks the project deleted; an admin can restore it and the purge
// job (scripts/purge-deleted-projects.js) hard-deletes it after PROJECT_PURGE_DAYS.
router.delete('/:id', async (req, res) => {
  try {
    const db = getDb();
    const r = await db.prepare(
      `UPDATE projects SET deleted_at = NOW(), deleted_by = ? WHERE id = ? AND deleted_at IS NULL`
    ).run(req.user.id, req.params.id);
    if (!r.rowCount) return res.status(404).json({ error: 'Project not found' });
    await audit(req, { action: 'project.delete', targetType: 'project', targetId: req.params.id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Permanent cascade delete (used only by the purge job). Not exposed over HTTP.
async function hardDeleteProject(id) {
  const db = getDb();
    const del = db.transaction(async () => {
      // io_imports (and everything hanging off an import) carry a project_id
      // FK but were never cascaded here, so any project with an IO import hit
      // an FK violation on delete and couldn't be removed from the UI at all.
      const ioImportIds = (await db.prepare('SELECT id FROM io_imports WHERE project_id = ?').all(id)).map(r => r.id);
      for (const importId of ioImportIds) {
        await db.prepare('DELETE FROM io_tags            WHERE import_id = ?').run(importId);
        await db.prepare('DELETE FROM io_hierarchy_nodes WHERE import_id = ?').run(importId);
        await db.prepare('DELETE FROM io_validation_log  WHERE import_id = ?').run(importId);
        await db.prepare('DELETE FROM io_audit_trail     WHERE import_id = ?').run(importId);
      }
      await db.prepare('DELETE FROM io_imports WHERE project_id = ?').run(id);

      const ioColumnMapIds = (await db.prepare('SELECT id FROM io_column_mappings WHERE project_id = ?').all(id)).map(r => r.id);
      for (const mapId of ioColumnMapIds) {
        await db.prepare('DELETE FROM io_hierarchy_configs WHERE column_map_id = ?').run(mapId);
      }
      await db.prepare('DELETE FROM io_column_mappings WHERE project_id = ?').run(id);

      const ioFunctionMapConfigIds = (await db.prepare('SELECT id FROM io_function_map_configs WHERE project_id = ?').all(id)).map(r => r.id);
      for (const configId of ioFunctionMapConfigIds) {
        await db.prepare('DELETE FROM io_function_mappings WHERE config_id = ?').run(configId);
      }
      await db.prepare('DELETE FROM io_function_map_configs WHERE project_id = ?').run(id);

      // eph_em_imports (and everything hanging off an import), plus the
      // eph_em_*_configs tables — same class of bug as io_imports above,
      // never cascaded from a project delete.
      const ephEmImportIds = (await db.prepare('SELECT id FROM eph_em_imports WHERE project_id = ?').all(id)).map(r => r.id);
      for (const importId of ephEmImportIds) {
        await db.prepare('DELETE FROM eph_em_import_rows WHERE import_id = ?').run(importId);
      }
      await db.prepare('DELETE FROM eph_em_imports WHERE project_id = ?').run(id);
      await db.prepare('DELETE FROM eph_em_column_mappings WHERE project_id = ?').run(id);

      const ephEmFunctionMapConfigIds = (await db.prepare('SELECT id FROM eph_em_function_map_configs WHERE project_id = ?').all(id)).map(r => r.id);
      for (const configId of ephEmFunctionMapConfigIds) {
        await db.prepare('DELETE FROM eph_em_function_mappings WHERE config_id = ?').run(configId);
      }
      await db.prepare('DELETE FROM eph_em_function_map_configs WHERE project_id = ?').run(id);
      await db.prepare('DELETE FROM eph_em_type_mapping_configs WHERE project_id = ?').run(id);

      // EPH pool + upload log — same class of bug.
      await db.prepare('DELETE FROM sfc_equipment_phases WHERE project_id = ?').run(id);
      await db.prepare('DELETE FROM sfc_imports WHERE project_id = ?').run(id);

      // Standalone project-scoped tables with no children.
      await db.prepare('DELETE FROM signal_mappings           WHERE project_id = ?').run(id);
      await db.prepare('DELETE FROM unit_resolved_connections WHERE project_id = ?').run(id);

      // hw_controllers/hw_imports (and everything hanging off an import) carry
      // a project_id FK but were never cascaded here — only the separate
      // DELETE /api/hw-controllers/:id route cascaded them, keyed by
      // controller not project. Any project with hardware data therefore hit
      // an FK violation on delete and couldn't be removed from the UI at all.
      const controllers = await db.prepare('SELECT id FROM hw_controllers WHERE project_id = ?').all(id);
      for (const { id: controllerId } of controllers) {
        const imports = await db.prepare('SELECT id FROM hw_imports WHERE hw_controller_id = ?').all(controllerId);
        for (const { id: importId } of imports) {
          const signals = await db.prepare('SELECT id FROM hw_signals WHERE hw_import_id = ?').all(importId);
          for (const { id: sigId } of signals) {
            await db.prepare('DELETE FROM instance_ios WHERE hw_signal_id = ?').run(sigId);
          }
          await db.prepare('DELETE FROM hw_signals WHERE hw_import_id = ?').run(importId);
          await db.prepare('DELETE FROM hw_excel_raw WHERE hw_import_id = ?').run(importId);
          await db.prepare('DELETE FROM hw_slot_subslots WHERE hw_import_id = ?').run(importId);
          await db.prepare('DELETE FROM hw_generated_cfgs WHERE hw_import_id = ?').run(importId);
          await db.prepare('DELETE FROM mrp_configs WHERE hw_import_id = ?').run(importId);
          await db.prepare('DELETE FROM hw_imports WHERE id = ?').run(importId);
        }
        await db.prepare('DELETE FROM hw_fieldbuses WHERE hw_controller_id = ?').run(controllerId);
        await db.prepare('DELETE FROM hw_controllers WHERE id = ?').run(controllerId);
      }
      // Imports created standalone before a controller was assigned.
      const strayImports = await db.prepare('SELECT id FROM hw_imports WHERE project_id = ?').all(id);
      for (const { id: importId } of strayImports) {
        const signals = await db.prepare('SELECT id FROM hw_signals WHERE hw_import_id = ?').all(importId);
        for (const { id: sigId } of signals) {
          await db.prepare('DELETE FROM instance_ios WHERE hw_signal_id = ?').run(sigId);
        }
        await db.prepare('DELETE FROM hw_signals WHERE hw_import_id = ?').run(importId);
        await db.prepare('DELETE FROM hw_excel_raw WHERE hw_import_id = ?').run(importId);
        await db.prepare('DELETE FROM hw_slot_subslots WHERE hw_import_id = ?').run(importId);
        await db.prepare('DELETE FROM hw_generated_cfgs WHERE hw_import_id = ?').run(importId);
        await db.prepare('DELETE FROM mrp_configs WHERE hw_import_id = ?').run(importId);
        await db.prepare('DELETE FROM hw_imports WHERE id = ?').run(importId);
      }

      await db.prepare(`DELETE FROM project_instances         WHERE project_id = ?`).run(id);
      await db.prepare(`DELETE FROM project_cmt_profiles      WHERE project_id = ?`).run(id);
      await db.prepare(`DELETE FROM project_user_projects     WHERE project_id = ?`).run(id);
      await db.prepare(`DELETE FROM project_hierarchy_folders WHERE project_id = ?`).run(id);
      await db.prepare(`DELETE FROM project_config_devices    WHERE project_id = ?`).run(id);
      await db.prepare(`DELETE FROM project_config            WHERE project_id = ?`).run(id);

      // Library / Composite CM Types / Unit Types are project-scoped (each
      // project owns its own clone) — tear down their full trees before the
      // project row itself, or the FK to projects(id) blocks the delete.
      await db.prepare(`DELETE FROM user_cm_block_prefs WHERE project_id = ?`).run(id);

      const cmIds = (await db.prepare(`SELECT id FROM lib_cm_types WHERE project_id = ?`).all(id)).map(r => r.id);
      for (const cmId of cmIds) {
        const blockIds = (await db.prepare(`SELECT id FROM lib_blocks WHERE cm_type_id = ?`).all(cmId)).map(r => r.id);
        for (const blockId of blockIds) {
          const varIds = (await db.prepare(`SELECT id FROM lib_variables WHERE block_id = ?`).all(blockId)).map(r => r.id);
          for (const varId of varIds) await db.prepare(`DELETE FROM lib_var_links WHERE var_id = ?`).run(varId);
          await db.prepare(`DELETE FROM lib_variables WHERE block_id = ?`).run(blockId);
          await db.prepare(`DELETE FROM lib_messages  WHERE block_id = ?`).run(blockId);
        }
        await db.prepare(`DELETE FROM lib_blocks   WHERE cm_type_id = ?`).run(cmId);
        await db.prepare(`DELETE FROM lib_em_roles WHERE cm_type_id = ?`).run(cmId);
      }
      await db.prepare(`DELETE FROM lib_cm_types WHERE project_id = ?`).run(id);

      const compIds = (await db.prepare(`SELECT id FROM composite_cm_types WHERE project_id = ?`).all(id)).map(r => r.id);
      for (const compId of compIds) {
        const modeIds = (await db.prepare(`SELECT id FROM composite_matrix_modes WHERE composite_id = ?`).all(compId)).map(r => r.id);
        for (const modeId of modeIds) await db.prepare(`DELETE FROM composite_matrix_cells WHERE mode_id = ?`).run(modeId);
        await db.prepare(`DELETE FROM composite_matrix_modes   WHERE composite_id = ?`).run(compId);
        await db.prepare(`DELETE FROM composite_matrix_columns WHERE composite_id = ?`).run(compId);
        await db.prepare(`DELETE FROM composite_cm_connections WHERE composite_id = ?`).run(compId);
        await db.prepare(`DELETE FROM composite_cm_members     WHERE composite_id = ?`).run(compId);
      }
      await db.prepare(`DELETE FROM composite_cm_types WHERE project_id = ?`).run(id);

      const unitTypeIds = (await db.prepare(`SELECT id FROM unit_types WHERE project_id = ?`).all(id)).map(r => r.id);
      for (const utId of unitTypeIds) {
        const memberIds = (await db.prepare(`SELECT id FROM unit_type_members WHERE unit_type_id = ?`).all(utId)).map(r => r.id);
        for (const memberId of memberIds) await db.prepare(`DELETE FROM unit_type_member_roles WHERE member_id = ?`).run(memberId);
        await db.prepare(`DELETE FROM unit_type_members            WHERE unit_type_id = ?`).run(utId);
        await db.prepare(`DELETE FROM unit_type_member_connections WHERE unit_type_id = ?`).run(utId);
      }
      await db.prepare(`DELETE FROM unit_instances WHERE project_id = ?`).run(id);
      await db.prepare(`DELETE FROM unit_types     WHERE project_id = ?`).run(id);

      await db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
    });
    await del();
}


// ── DELETE /api/projects/:projectId/instances/:instanceName ──────────────────
// Delete an instance and all its related data (derived values, IOs, matrix overrides, etc)
router.delete('/:projectId/instances/:instanceName', async (req, res) => {
  try {
    const db = getDb();
    const { projectId, instanceName } = req.params;

    await db.transaction(async () => {
      // First, get the instance ID so we can delete unit_resolved_connections if needed
      // (cm_type comes along for the audit entry, which has to be written while the
      // row still exists).
      const instance = await db.prepare(
        'SELECT id, instance_name, cm_type FROM project_instances WHERE project_id = ? AND instance_name = ?'
      ).get(projectId, instanceName);

      if (!instance) {
        throw new Error('Instance not found');
      }

      const instanceId = instance.id;

      await auditInstanceDelete(db, {
        projectId: Number(projectId),
        instance,
        source: 'ui',
        location: 'Instances > Grid',
      });

      // Delete all related data in order (respect any foreign key constraints)
      await db.prepare(
        'DELETE FROM instance_ios WHERE project_id = ? AND instance_name = ?'
      ).run(projectId, instanceName);

      await db.prepare(
        'DELETE FROM instance_derived_values WHERE project_id = ? AND instance_name = ?'
      ).run(projectId, instanceName);

      await db.prepare(
        'DELETE FROM instance_matrix_overrides WHERE project_id = ? AND instance_name = ?'
      ).run(projectId, instanceName);

      await db.prepare(
        'DELETE FROM signal_mappings WHERE project_id = ? AND instance_name = ?'
      ).run(projectId, instanceName);

      await db.prepare(
        'DELETE FROM unit_resolved_connections WHERE project_id = ? AND unit_instance_id = ?'
      ).run(projectId, instanceId);

      // Finally, delete the instance itself
      await db.prepare(
        'DELETE FROM project_instances WHERE id = ? AND project_id = ?'
      ).run(instanceId, projectId);
    })();

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/projects/:projectId/instances/bulk-delete ──────────────────────
// Delete many instances (and all their related data) in one request. Same
// tables/order as the single-instance DELETE above, but each step runs once
// against the whole batch (WHERE ... IN (...)) instead of once per instance —
// multi-selecting hundreds/thousands of rows in the grid and deleting them
// used to fire one HTTP request + 6 sequential queries per instance, which at
// a couple thousand instances took 15+ seconds. Body: { instanceNames: [...] }.
router.post('/:projectId/instances/bulk-delete', async (req, res) => {
  try {
    const db = getDb();
    const { projectId } = req.params;
    const { instanceNames } = req.body || {};

    if (!Array.isArray(instanceNames) || !instanceNames.length) {
      return res.status(400).json({ error: 'instanceNames array required' });
    }

    const deletedCount = await db.transaction(async () => {
      const placeholders = instanceNames.map(() => '?').join(',');

      const instances = await db.prepare(
        `SELECT id, instance_name, cm_type FROM project_instances WHERE project_id = ? AND instance_name IN (${placeholders})`
      ).all(projectId, ...instanceNames);
      const instanceIds = instances.map(i => i.id);

      // Written before the rows go, and under one batch id so the whole
      // multi-select reads as a single operation in the log.
      const batchId = newBatchId();
      for (const instance of instances) {
        await auditInstanceDelete(db, {
          projectId: Number(projectId),
          instance,
          batchId,
          source: 'ui',
          location: 'Instances > Grid',
        });
      }

      await db.prepare(
        `DELETE FROM instance_ios WHERE project_id = ? AND instance_name IN (${placeholders})`
      ).run(projectId, ...instanceNames);

      await db.prepare(
        `DELETE FROM instance_derived_values WHERE project_id = ? AND instance_name IN (${placeholders})`
      ).run(projectId, ...instanceNames);

      await db.prepare(
        `DELETE FROM instance_matrix_overrides WHERE project_id = ? AND instance_name IN (${placeholders})`
      ).run(projectId, ...instanceNames);

      await db.prepare(
        `DELETE FROM signal_mappings WHERE project_id = ? AND instance_name IN (${placeholders})`
      ).run(projectId, ...instanceNames);

      if (instanceIds.length) {
        const idPlaceholders = instanceIds.map(() => '?').join(',');
        await db.prepare(
          `DELETE FROM unit_resolved_connections WHERE project_id = ? AND unit_instance_id IN (${idPlaceholders})`
        ).run(projectId, ...instanceIds);
      }

      const result = await db.prepare(
        `DELETE FROM project_instances WHERE project_id = ? AND instance_name IN (${placeholders})`
      ).run(projectId, ...instanceNames);

      return result.rowCount;
    })();

    res.json({ success: true, deletedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/projects/:projectId/instances/audit-log ─────────────────────────
// Instance change feed. Mirrors the Library audit endpoint, plus an `instance`
// filter — entity_key holds instance_name, the identity that survives a save.
router.get('/:projectId/instances/audit-log', async (req, res) => {
  try {
    const db = getDb();
    const projectId = Number(req.params.projectId);

    const limit  = Math.min(Number(req.query.limit) || 50, 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    const where  = ['entity_type = ?', 'project_id = ?'];
    const params = [INSTANCE_ENTITY_TYPE, projectId];

    if (req.query.instance) { where.push('entity_key ILIKE ?'); params.push(`%${req.query.instance}%`); }
    if (req.query.user)     { where.push('changed_by ILIKE ?'); params.push(`%${req.query.user}%`); }
    if (req.query.action)   { where.push('action = ?');         params.push(req.query.action); }
    if (req.query.from)     { where.push('changed_at >= ?');    params.push(req.query.from); }
    if (req.query.to)       { where.push('changed_at <= ?');    params.push(req.query.to); }

    const whereSql = where.join(' AND ');

    const entries = await db.prepare(`
      SELECT id, project_id, batch_id, entity_type, entity_id, entity_key, action,
             field_changes, description, changed_by, reason, source, changed_at,
             location, object_label, context_cm_type
      FROM audit_log
      WHERE ${whereSql}
      ORDER BY changed_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const countRow = await db.prepare(
      `SELECT COUNT(*) AS count FROM audit_log WHERE ${whereSql}`
    ).get(...params);

    res.json({ entries, total: Number(countRow?.count) || 0, limit, offset });
  } catch (err) {
    console.error('[Projects] Instance audit-log error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.hardDeleteProject = hardDeleteProject;
