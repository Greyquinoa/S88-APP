// src/routes/admin.js — /api/admin: users, password reset, all-projects view, audit log.
// Mounted behind requireAuth + csrfCheck + requireAdmin (see server.js).
'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { getDb } = require('../db');
const { audit } = require('../auth/audit');
const { hashPassword, verifyPassword, checkPolicy, generatePassword } = require('../auth/password');
const { revokeUserSessions } = require('../auth/sessions');

const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const UUID = z.string().uuid();
// Login ID: an email address or a plain username such as "admin".
const email = z.string().trim().toLowerCase().min(3).max(254).regex(/^\S+$/, 'Login ID must not contain spaces');

const userCols = `id, email, display_name, role, is_active, failed_login_count, locked_until,
                  password_changed_at, created_at, last_login_at`;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(e =>
  e instanceof HttpError ? res.status(e.status).json({ error: e.message }) : next(e));
const parse = (schema, data) => {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, r.error.issues.map(i => i.message).join('; '));
  return r.data;
};
const parseId = (v) => parse(UUID, v);

// The last active admin can never be disabled or demoted. The FOR UPDATE lock
// serialises concurrent attempts so two admins cannot each remove "the other one".
async function assertNotLastAdmin(db, userId) {
  const admins = await db.prepare(`SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE FOR UPDATE`).all();
  if (admins.length === 1 && admins[0].id === userId) {
    throw new HttpError(409, 'The last active administrator cannot be disabled or demoted.');
  }
}

// ── Users ─────────────────────────────────────────────────────────────────────
router.get('/users', wrap(async (_req, res) => {
  res.json(await getDb().prepare(`SELECT ${userCols} FROM users ORDER BY LOWER(email)`).all());
}));

const createSchema = z.object({
  email,
  displayName: z.string().trim().max(120).default(''),
  role: z.enum(['admin', 'user']).default('user'),
  password: z.string().max(256).optional(),
}).strict();

router.post('/users', wrap(async (req, res) => {
  const body = parse(createSchema, req.body);
  const generated = !body.password;
  const password = body.password || generatePassword();
  const policy = await checkPolicy(password, { email: body.email, displayName: body.displayName });
  if (policy) throw new HttpError(400, policy);

  const db = getDb();
  if (await db.prepare('SELECT 1 AS x FROM users WHERE LOWER(email) = ?').get(body.email)) {
    throw new HttpError(409, 'A user with this email already exists.');
  }
  const row = await db.prepare(`
    INSERT INTO users (email, display_name, password_hash, role, created_by)
    VALUES (?,?,?,?,?) RETURNING ${userCols}
  `).get(body.email, body.displayName, await hashPassword(password), body.role, req.user.id);
  await audit(req, { action: 'user.create', targetType: 'user', targetId: row.id, details: { email: row.email, role: row.role } });
  // A generated password is returned exactly once and never stored or logged.
  res.status(201).json({ user: row, ...(generated ? { generatedPassword: password } : {}) });
}));

const patchSchema = z.object({
  role: z.enum(['admin', 'user']).optional(),
  isActive: z.boolean().optional(),
  displayName: z.string().trim().max(120).optional(),
  unlock: z.literal(true).optional(),
}).strict();

router.patch('/users/:id', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const body = parse(patchSchema, req.body);
  const db = getDb();

  const updated = await db.transaction(async () => {
    const cur = await db.prepare('SELECT * FROM users WHERE id = ? FOR UPDATE').get(id);
    if (!cur) throw new HttpError(404, 'User not found');
    const losesAdmin = cur.role === 'admin' && cur.is_active &&
      ((body.role && body.role !== 'admin') || body.isActive === false);
    if (losesAdmin) await assertNotLastAdmin(db, id);

    const row = await db.prepare(`
      UPDATE users SET
        role = COALESCE(?, role),
        is_active = COALESCE(?, is_active),
        display_name = COALESCE(?, display_name),
        failed_login_count = CASE WHEN ? THEN 0 ELSE failed_login_count END,
        locked_until = CASE WHEN ? THEN NULL ELSE locked_until END
      WHERE id = ? RETURNING ${userCols}
    `).get(body.role ?? null, body.isActive ?? null, body.displayName ?? null, !!body.unlock, !!body.unlock, id);

    if (body.isActive === false || (body.role && body.role !== cur.role)) await revokeUserSessions(id);
    return { before: cur, after: row };
  })();

  const { before, after } = updated;
  if (body.role && body.role !== before.role) await audit(req, { action: 'user.role_change', targetType: 'user', targetId: id, details: { from: before.role, to: body.role } });
  if (body.isActive !== undefined && body.isActive !== before.is_active) await audit(req, { action: body.isActive ? 'user.enable' : 'user.disable', targetType: 'user', targetId: id });
  if (body.unlock) await audit(req, { action: 'user.unlock', targetType: 'user', targetId: id });
  res.json(after);
}));

// Step-up + per-admin throttle so a hijacked admin session cannot brute-force the admin's own password here.
const resetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  handler: (_q, r) => r.status(429).json({ error: 'Too many attempts. Try again later.' }),
  keyGenerator: (req) => `reset:${req.user?.id}`, validate: { keyGeneratorIpFallback: false },
});
const resetSchema = z.object({
  adminPassword: z.string().min(1).max(256),
  newPassword: z.string().max(256).optional(),       // omitted → server generates one
}).strict();

router.post('/users/:id/reset-password', resetLimiter, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const body = parse(resetSchema, req.body);
  if (id === req.user.id) throw new HttpError(400, 'Use "Change password" to change your own password.');

  const db = getDb();
  const me = await db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!(await verifyPassword(me.password_hash, body.adminPassword))) {
    await audit(req, { action: 'admin.password_reset', outcome: 'failure', targetType: 'user', targetId: id, details: { reason: 'bad_admin_password' } });
    throw new HttpError(403, 'Your password is incorrect.');
  }
  const target = await db.prepare('SELECT id, email, display_name FROM users WHERE id = ?').get(id);
  if (!target) throw new HttpError(404, 'User not found');

  const generated = !body.newPassword;
  const password = body.newPassword || generatePassword();
  const policy = await checkPolicy(password, { email: target.email, displayName: target.display_name });
  if (policy) throw new HttpError(400, policy);
  const hash = await hashPassword(password);

  await db.transaction(async () => {
    await db.prepare(`UPDATE users SET password_hash = ?, password_changed_at = NOW(),
                      failed_login_count = 0, locked_until = NULL WHERE id = ?`).run(hash, id);
    await revokeUserSessions(id);
  })();
  await audit(req, { action: 'admin.password_reset', targetType: 'user', targetId: id, details: { target_email: target.email, generated } });
  res.json({ password, generated });     // shown once; never stored in plaintext or logged
}));

// ── Projects (all users') ─────────────────────────────────────────────────────
router.get('/projects', wrap(async (_req, res) => {
  const rows = await getDb().prepare(`
    SELECT p.id, p.name, p.comment, p.created_at, p.updated_at, p.deleted_at,
           p.owner_id, u.email AS owner_email, u.display_name AS owner_name,
           (SELECT COALESCE(json_agg(mu.email ORDER BY mu.email), '[]'::json)
              FROM project_members pm JOIN users mu ON mu.id = pm.user_id WHERE pm.project_id = p.id) AS members,
           (SELECT COUNT(*) FROM io_imports i WHERE i.project_id = p.id)
         + (SELECT COUNT(*) FROM hw_imports h WHERE h.project_id = p.id)
         + (SELECT COUNT(*) FROM eph_em_imports e WHERE e.project_id = p.id)
         + (SELECT COUNT(*) FROM sfc_imports s WHERE s.project_id = p.id) AS import_count,
           (SELECT COUNT(*) FROM project_instances pi WHERE pi.project_id = p.id) AS instance_count
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id
    ORDER BY LOWER(p.name)
  `).all();
  res.json(rows.map(r => ({ ...r, import_count: Number(r.import_count), instance_count: Number(r.instance_count) })));
}));

const assignSchema = z.object({ ownerId: UUID }).strict();
router.patch('/projects/:id', wrap(async (req, res) => {
  const projectId = parse(z.coerce.number().int().positive(), req.params.id);
  const { ownerId } = parse(assignSchema, req.body);
  const db = getDb();
  const owner = await db.prepare('SELECT id, email FROM users WHERE id = ? AND is_active = TRUE').get(ownerId);
  if (!owner) throw new HttpError(404, 'Target user not found or disabled');
  const prev = await db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(projectId);
  if (!prev) throw new HttpError(404, 'Project not found');
  await db.prepare('UPDATE projects SET owner_id = ?, updated_at = NOW() WHERE id = ?').run(ownerId, projectId);
  await audit(req, { action: 'admin.project.assign', targetType: 'project', targetId: projectId, details: { from: prev.owner_id, to: ownerId } });
  res.json({ ok: true });
}));

// Which projects can this user use? Owned projects are always included.
router.get('/users/:id/projects', wrap(async (req, res) => {
  const userId = parse(UUID, req.params.id);
  const db = getDb();
  if (!await db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(userId)) throw new HttpError(404, 'User not found');
  const rows = await db.prepare(`
    SELECT p.id, p.name, u.email AS owner_email, (p.owner_id = ?::uuid) AS is_owner,
           EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?::uuid) AS is_member
    FROM projects p LEFT JOIN users u ON u.id = p.owner_id
    WHERE p.deleted_at IS NULL ORDER BY LOWER(p.name)
  `).all(userId, userId);
  res.json(rows);
}));

// Replace the set of (non-owned) projects this user is a member of.
const membershipSchema = z.object({ projectIds: z.array(z.coerce.number().int().positive()).max(5000) }).strict();
router.put('/users/:id/projects', wrap(async (req, res) => {
  const userId = parse(UUID, req.params.id);
  const { projectIds } = parse(membershipSchema, req.body);
  const db = getDb();
  if (!await db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(userId)) throw new HttpError(404, 'User not found');
  const want = [...new Set(projectIds)];
  if (want.length) {
    const found = await db.prepare(`SELECT id FROM projects WHERE deleted_at IS NULL AND id IN (${want.map(() => '?').join(',')})`).all(...want);
    if (found.length !== want.length) throw new HttpError(400, 'Unknown project in list');
  }
  const before = (await db.prepare('SELECT project_id FROM project_members WHERE user_id = ?').all(userId)).map(r => r.project_id);
  await db.transaction(async () => {
    await db.prepare('DELETE FROM project_members WHERE user_id = ?').run(userId);
    for (const pid of want) {
      await db.prepare('INSERT INTO project_members (project_id, user_id, added_by) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING project_id')
        .run(pid, userId, req.user.id);
    }
  })();
  await audit(req, { action: 'admin.user.projects', targetType: 'user', targetId: userId,
    details: { added: want.filter(i => !before.includes(i)), removed: before.filter(i => !want.includes(i)) } });
  res.json({ ok: true });
}));

router.post('/projects/:id/restore', wrap(async (req, res) => {
  const projectId = parse(z.coerce.number().int().positive(), req.params.id);
  const r = await getDb().prepare(
    'UPDATE projects SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND deleted_at IS NOT NULL'
  ).run(projectId);
  if (!r.rowCount) throw new HttpError(404, 'Project not found or not deleted');
  await audit(req, { action: 'admin.project.restore', targetType: 'project', targetId: projectId });
  res.json({ ok: true });
}));

// ── Audit log viewer ──────────────────────────────────────────────────────────
const auditQuery = z.object({
  actor: z.string().trim().max(254).optional(),
  action: z.string().trim().max(100).optional(),
  from: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  to:   z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
}).strict();

router.get('/audit-log', wrap(async (req, res) => {
  const q = parse(auditQuery, req.query);
  const where = [], params = [];
  if (q.actor)  { where.push('actor_email ILIKE ?'); params.push(`%${q.actor}%`); }
  if (q.action) { where.push('action LIKE ?');       params.push(`${q.action}%`); }
  if (q.from)   { where.push('at >= ?::timestamptz'); params.push(q.from); }
  if (q.to)     { where.push("at < (?::timestamptz + INTERVAL '1 day')"); params.push(q.to); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM security_audit_log ${w}`).get(...params);
  const rows = await db.prepare(`
    SELECT id, at, actor_user_id, actor_email, action, target_type, target_id, ip, outcome, details
    FROM security_audit_log ${w} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?
  `).all(...params, q.limit, q.offset);
  res.json({ total: Number(total.n), rows });
}));

module.exports = router;
