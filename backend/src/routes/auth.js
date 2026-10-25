// src/routes/auth.js — /api/auth: login, logout, me, change-password.
// Login logic lives here and in src/auth/* only (kept separate from authorization).
'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { getDb } = require('../db');
const { config } = require('../auth/config');
const { audit } = require('../auth/audit');
const { hashPassword, verifyPassword, dummyHash, checkPolicy } = require('../auth/password');
const { createSession, revokeSession, revokeUserSessions, setCookie, clearCookie } = require('../auth/sessions');
const { requireAuth, csrfCheck } = require('../auth/middleware');

const router = express.Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const GENERIC = 'Invalid email or password.';
const tooMany = (_req, res) => res.status(429).json({ error: 'Too many attempts. Try again later.', code: 'rate_limited' });

// Per-IP and per-email limits on login. (In-memory store: fine for one instance;
// use a shared store if the API is ever scaled out.)
const ipLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, handler: tooMany });
const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, handler: tooMany,
  keyGenerator: (req) => `email:${String(req.body?.email || '').trim().toLowerCase().slice(0, 254)}`,
  validate: { keyGeneratorIpFallback: false },
});
const changePwLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, handler: tooMany,
  keyGenerator: (req) => `user:${req.user?.id || 'anon'}`,
  validate: { keyGeneratorIpFallback: false },
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(3).max(254),
  password: z.string().min(1).max(256),
}).strict();

const changeSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(1).max(256),
}).strict();

const publicUser = (u) => ({ id: u.id, email: u.email, displayName: u.displayName, role: u.role });

router.post('/login', ipLimiter, emailLimiter, async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: GENERIC });
    const { email, password } = parsed.data;

    const db = getDb();
    const user = await db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(email);

    // Always run a hash comparison so timing does not reveal whether the email exists.
    const ok = await verifyPassword(user ? user.password_hash : await dummyHash(), password);
    const locked = !!(user?.locked_until && new Date(user.locked_until) > new Date());

    if (!user || !ok || locked || !user.is_active) {
      let reason = !user ? 'unknown_email' : locked ? 'locked' : !user.is_active ? 'disabled' : 'bad_password';
      if (user && user.is_active && !locked && !ok) {
        const upd = await db.prepare(`
          UPDATE users SET
            failed_login_count = CASE WHEN failed_login_count + 1 >= ? THEN 0 ELSE failed_login_count + 1 END,
            locked_until = CASE WHEN failed_login_count + 1 >= ? THEN NOW() + (? * INTERVAL '1 minute') ELSE locked_until END
          WHERE id = ?
          RETURNING locked_until, (failed_login_count = 0) AS just_locked
        `).get(config.maxFailedLogins, config.maxFailedLogins, config.lockMinutes, user.id);
        if (upd?.just_locked) {
          await audit(req, { action: 'auth.lock', actor: user, targetType: 'user', targetId: user.id, details: { minutes: config.lockMinutes } });
        }
      }
      await audit(req, { action: 'auth.login', outcome: 'failure', actor: user || undefined, targetType: 'user', targetId: user?.id, details: { reason, email } });
      return res.status(401).json({ error: GENERIC });
    }

    // Success: fresh session every login (prevents fixation); drop any session the browser already had.
    if (req.session) await revokeSession(req.session.id);
    await db.prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW() WHERE id = ?').run(user.id);
    const { token, csrf } = await createSession(req, user.id);
    setCookie(res, token);
    const u = { id: user.id, email: user.email, displayName: user.display_name, role: user.role };
    await audit(req, { action: 'auth.login', actor: u, targetType: 'user', targetId: u.id });
    res.json({ user: publicUser(u), csrfToken: csrf });
  } catch (e) { next(e); }
});

router.post('/logout', requireAuth, csrfCheck, async (req, res, next) => {
  try {
    await revokeSession(req.session.id);
    clearCookie(res);
    await audit(req, { action: 'auth.logout', targetType: 'user', targetId: req.user.id });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user), csrfToken: req.session.csrf });
});

router.post('/change-password', requireAuth, csrfCheck, changePwLimiter, async (req, res, next) => {
  try {
    const parsed = changeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Current and new password are required.' });
    const { currentPassword, newPassword } = parsed.data;

    const db = getDb();
    const row = await db.prepare('SELECT password_hash, display_name FROM users WHERE id = ?').get(req.user.id);
    if (!(await verifyPassword(row.password_hash, currentPassword))) {
      await audit(req, { action: 'auth.password_change', outcome: 'failure', targetType: 'user', targetId: req.user.id, details: { reason: 'bad_current_password' } });
      return res.status(400).json({ error: 'Current password is incorrect.' });
    }
    const policy = await checkPolicy(newPassword, { email: req.user.email, displayName: row.display_name });
    if (policy) return res.status(400).json({ error: policy });
    if (newPassword === currentPassword) return res.status(400).json({ error: 'New password must differ from the current one.' });

    const hash = await hashPassword(newPassword);
    await db.transaction(async () => {
      await db.prepare('UPDATE users SET password_hash = ?, password_changed_at = NOW() WHERE id = ?').run(hash, req.user.id);
      await revokeUserSessions(req.user.id, req.session.id);   // every other session dies
    })();
    await audit(req, { action: 'auth.password_change', targetType: 'user', targetId: req.user.id });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

module.exports = router;
