// src/auth/access.js — central, deny-by-default, object-level authorization.
//
// Every /api request that reaches this guard must match a RULE below that says
// which project it belongs to (or that it is global reference data). A URL that
// matches no rule is refused (403), so a newly added route fails CLOSED until it
// is given an access rule here. Ownership is decided by authorize().
'use strict';
const { getDb } = require('../db');
const { audit } = require('./audit');

// ── Policy ────────────────────────────────────────────────────────────────────
// authorize(user, project) → 'allow' | 'notfound'.
// Users get 404 (not 403) for other people's projects so existence is not leaked.
function authorize(user, project) {
  if (!project) return 'notfound';
  if (user.role === 'admin') return 'allow';
  if (project.deleted_at) return 'notfound';
  if (project.owner_id && project.owner_id === user.id) return 'allow';
  return project.is_member ? 'allow' : 'notfound';
}

// ── Resolver helpers ──────────────────────────────────────────────────────────
const GLOBAL = { kind: 'global' };           // shared reference data: any signed-in user
const ADMIN  = { kind: 'admin' };            // shared data a regular user may read/edit but not delete
const NONE   = { kind: 'handler' };          // handler filters by user itself (list/create)
// Shared reference data: any signed-in user may read and edit; DELETE is admin-only
// (including any delete route added here later).
const sharedData = (_m, req) => (req.method === 'DELETE' ? ADMIN : GLOBAL);
const projects = (...ids) => ({ kind: 'projects', ids: ids.filter(i => i != null) });

const num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const one = async (sql, id) => {
  const n = num(id);
  if (!n) return projects();                 // unparsable id → resolves to nothing → 404
  const r = await getDb().prepare(sql).get(n);
  return projects(r?.project_id);
};
const viaTable = (table) => (m) => one(`SELECT project_id FROM ${table} WHERE id = ?`, m[1]);
const direct = (m) => projects(num(m[1]));

const byProjectName = async (req) => {
  const name = req.body?.projectName;
  if (typeof name !== 'string' || !name) return projects();
  const r = await getDb().prepare('SELECT id AS project_id FROM projects WHERE name = ?').get(name);
  return projects(r?.project_id);
};

const fromBody = async (req) => {
  const ids = [num(req.body?.projectId)];
  if (req.body?.importId != null) {
    const r = await getDb().prepare('SELECT project_id FROM io_imports WHERE id = ?').get(num(req.body.importId) || 0);
    ids.push(r?.project_id);
    if (!r) return projects();               // referenced import doesn't exist
  }
  if (ids[0] == null) return projects();
  return projects(...ids);
};

const instanceIds = async (req) => {
  const list = Array.isArray(req.body?.instanceIds) ? req.body.instanceIds.map(num) : [];
  if (!list.length || list.some(i => i == null)) return projects();
  const rows = await getDb().prepare(
    `SELECT DISTINCT project_id FROM project_instances WHERE id IN (${list.map(() => '?').join(',')})`
  ).all(...list);
  return projects(...rows.map(r => r.project_id));
};

// [regex on path after /api, resolver(match, req)]. First match wins. Methods are
// not distinguished: ownership applies to reads and writes alike.
const RULES = [
  [/^\/health\/?$/,                                   () => GLOBAL],
  [/^\/projects\/?$/,                                 () => NONE],
  // Save As: authorised against the project being copied; a never-saved project
  // has no source (handler checks name ownership itself).
  [/^\/projects\/save-as\/?$/,                        (_m, req) => (req.body?.sourceProjectId == null
                                                        ? NONE : projects(num(req.body.sourceProjectId)))],
  [/^\/projects\/(\d+)(?:\/|$)/,                      direct],
  [/^\/unit-types\/project\/(\d+)(?:\/|$)/,           direct],
  [/^\/io\/hierarchy-levels\/?$/,                     () => GLOBAL],
  [/^\/io\/imports\/latest\/?$/,                      () => NONE],
  [/^\/io\/project\/(\d+)(?:\/|$)/,                   direct],
  [/^\/io\/imports\/(\d+)(?:\/|$)/,                   viaTable('io_imports')],
  [/^\/eph-em\/project\/(\d+)(?:\/|$)/,               direct],
  [/^\/eph-em\/imports\/(\d+)(?:\/|$)/,               viaTable('eph_em_imports')],
  [/^\/hw-config\/project\/(\d+)(?:\/|$)/,            direct],
  [/^\/hw-config\/imports\/(\d+)(?:\/|$)/,            viaTable('hw_imports')],
  // Shared hardware catalogue / templates (not project data).
  [/^\/hw-config\/(?:utils|signal-types|module-templates|hardware-resolution|slot-compat|catalogue|station-auto-slots|slot-default-subslots)(?:\/|$)/, sharedData],
  [/^\/hw-controllers\/?$/,                           (_m, req) => projects(num(req.query.projectId ?? req.body?.projectId))],
  [/^\/hw-controllers\/(\d+)(?:\/|$)/,                viaTable('hw_controllers')],
  [/^\/hw-fieldbuses\/?$/,                            (_m, req) => one('SELECT project_id FROM hw_controllers WHERE id = ?', req.query.controllerId ?? req.body?.hw_controller_id)],
  [/^\/hw-fieldbuses\/(\d+)(?:\/|$)/,                 (m) => one('SELECT c.project_id FROM hw_fieldbuses f JOIN hw_controllers c ON c.id = f.hw_controller_id WHERE f.id = ?', m[1])],
  [/^\/mrp\/(\d+)(?:\/|$)/,                           viaTable('hw_imports')],
  [/^\/signal-mappings\/project\/(\d+)(?:\/|$)/,      direct],
  [/^\/signal-mappings\/(\d+)\/?$/,                   viaTable('signal_mappings')],
  [/^\/io-connections\/project\/(\d+)(?:\/|$)/,       direct],
  [/^\/io-connections\/(\d+)\/?$/,                    (m) => one('SELECT c.project_id FROM lib_io_connections l JOIN lib_cm_types c ON c.id = l.cm_type_id WHERE l.id = ?', m[1])],
  [/^\/connections\/project\/(\d+)(?:\/|$)/,          direct],
  [/^\/connections\/(?:derived-values|matrix-override)\/(\d+)(?:\/|$)/, direct],
  [/^\/connections\/(\d+)\//,                         direct],
  [/^\/module-parameters(?:\/|$)/,                    sharedData],
  [/^\/valve-commands\/?$/,                           sharedData],
  [/^\/(?:workflow|instance-conflicts|io-conflicts)(?:\/|$)/, (_m, req) => fromBody(req)],
  [/^\/reconciliation\/project\/(\d+)(?:\/|$)/,       direct],
  [/^\/reconciliation\/instances\/bulk-/,             (_m, req) => instanceIds(req)],
  [/^\/reconciliation\/instances\/(\d+)(?:\/|$)/,     viaTable('project_instances')],
  [/^\/sfc-import\/project\/(\d+)(?:\/|$)/,           direct],
  [/^\/grid\/project\/(\d+)(?:\/|$)/,                 direct],
  [/^\/sfc-import\/phases\/(\d+)(?:\/|$)/,            viaTable('sfc_equipment_phases')],
  [/^\/simit-export\/(\d+)(?:\/|$)/,                  direct],
  [/^\/generate\/history(?:\/|$)/,                    () => NONE],
  [/^\/generate(?:\/stream)?\/?$/,                    (_m, req) => byProjectName(req)],
];

// Admin actions worth an audit row when the project belongs to someone else.
// Reads are logged once per admin+project per 10 min so grids don't flood the log.
const seenOpen = new Map();
const isSensitiveRead = (p) => /export|download|generate/i.test(p);

async function auditAdminAccess(req, projectIds, owners) {
  const foreign = projectIds.filter(id => owners.get(id) && owners.get(id) !== req.user.id);
  if (!foreign.length) return;
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const path = req.originalUrl.split('?')[0];
  for (const id of foreign) {
    if (!write && !isSensitiveRead(path)) {
      const key = `${req.user.id}:${id}`;
      const last = seenOpen.get(key) || 0;
      if (Date.now() - last < 10 * 60 * 1000) continue;
      seenOpen.set(key, Date.now());
    }
    await audit(req, {
      action: write ? 'admin.project.modify' : (isSensitiveRead(path) ? 'admin.project.export' : 'admin.project.open'),
      targetType: 'project', targetId: id,
      details: { owner_id: owners.get(id), method: req.method, path },
    });
  }
}

async function accessGuard(req, res, next) {
  try {
    let resolved = null;
    for (const [re, fn] of RULES) {
      const m = req.path.match(re);
      if (m) { resolved = await fn(m, req); break; }
    }
    if (!resolved) {
      console.warn(`[Access] No access rule for ${req.method} ${req.path} — refusing`);
      await audit(req, { action: 'authz.no_rule', outcome: 'failure', targetType: 'route', targetId: `${req.method} ${req.path}` });
      return res.status(403).json({ error: 'Access rule missing for this route', code: 'forbidden' });
    }
    if (resolved.kind === 'global' || resolved.kind === 'handler') return next();
    if (resolved.kind === 'admin') {
      if (req.user.role === 'admin') return next();
      await audit(req, { action: 'authz.denied', outcome: 'failure', targetType: 'route', targetId: `${req.method} ${req.path}` });
      return res.status(403).json({ error: 'Only an administrator can delete shared catalogue data', code: 'forbidden_admin_only' });
    }

    const ids = [...new Set(resolved.ids)];
    const notFound = () => res.status(404).json({ error: 'Not found' });
    if (!ids.length) return req.user.role === 'admin' ? next() : notFound();

    const rows = await getDb().prepare(
      `SELECT id, owner_id, deleted_at,
            EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = projects.id AND pm.user_id = ?::uuid) AS is_member
     FROM projects WHERE id IN (${ids.map(() => '?').join(',')})`
    ).all(req.user.id, ...ids);
    const byId = new Map(rows.map(r => [r.id, r]));
    for (const id of ids) {
      if (authorize(req.user, byId.get(id)) !== 'allow') {
        if (req.user.role !== 'admin') {
          await audit(req, { action: 'authz.denied', outcome: 'failure', targetType: 'project', targetId: id });
        }
        return notFound();
      }
    }
    if (req.user.role === 'admin') {
      await auditAdminAccess(req, ids, new Map(rows.map(r => [r.id, r.owner_id])));
    }
    req.projectIds = ids;
    next();
  } catch (e) { next(e); }
}

module.exports = { accessGuard, authorize, RULES };
