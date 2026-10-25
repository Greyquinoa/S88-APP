// src/auth/sessions.js — server-side sessions. Only the SHA-256 of the cookie token is stored.
'use strict';
const crypto = require('crypto');
const { getDb } = require('../db');
const { config } = require('./config');
const { clientIp } = require('./audit');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function createSession(req, userId) {
  const token = crypto.randomBytes(32).toString('base64url');  // 256-bit
  const csrf  = crypto.randomBytes(32).toString('base64url');
  await getDb().prepare(`
    INSERT INTO sessions (user_id, token_hash, csrf_token, expires_at, ip, user_agent)
    VALUES (?,?,?, NOW() + (? * INTERVAL '1 hour'), ?, ?)
  `).run(userId, sha256(token), csrf, config.absoluteTimeoutHrs, clientIp(req),
         (req.get('user-agent') || '').slice(0, 300) || null);
  return { token, csrf };
}

// Returns { session, user } or null. Enforces revocation, absolute + idle timeout, active user.
async function lookupSession(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const row = await getDb().prepare(`
    SELECT s.id AS sid, s.csrf_token, s.last_seen_at,
           u.id, u.email, u.display_name, u.role, u.is_active
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
      AND s.revoked_at IS NULL
      AND s.expires_at > NOW()
      AND s.last_seen_at > NOW() - (? * INTERVAL '1 minute')
      AND u.is_active = TRUE
  `).get(sha256(token), config.idleTimeoutMin);
  if (!row) return null;

  // Throttled last_seen update: at most one write per session per minute.
  if (Date.now() - new Date(row.last_seen_at).getTime() > config.lastSeenThrottleSec * 1000) {
    getDb().prepare(`UPDATE sessions SET last_seen_at = NOW() WHERE id = ?`).run(row.sid).catch(() => {});
  }
  return {
    session: { id: row.sid, csrf: row.csrf_token },
    user: { id: row.id, email: row.email, displayName: row.display_name, role: row.role },
  };
}

const revokeSession = (id) =>
  getDb().prepare(`UPDATE sessions SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL`).run(id);

// exceptSessionId: keep the caller's own session (used by self-service password change).
const revokeUserSessions = (userId, exceptSessionId = null) =>
  getDb().prepare(`
    UPDATE sessions SET revoked_at = NOW()
    WHERE user_id = ? AND revoked_at IS NULL AND (?::uuid IS NULL OR id <> ?::uuid)
  `).run(userId, exceptSessionId, exceptSessionId);

function setCookie(res, token) {
  res.cookie(config.cookieName, token, {
    httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', path: '/',
    maxAge: config.absoluteTimeoutHrs * 3600 * 1000,
  });
}
const clearCookie = (res) =>
  res.clearCookie(config.cookieName, { httpOnly: true, secure: config.cookieSecure, sameSite: 'lax', path: '/' });

module.exports = { createSession, lookupSession, revokeSession, revokeUserSessions, setCookie, clearCookie };
