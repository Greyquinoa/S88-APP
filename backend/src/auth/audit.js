// src/auth/audit.js — append-only security audit events. Never throws into the request.
'use strict';
const { getDb } = require('../db');

const clientIp = (req) => (req && (req.ip || req.socket?.remoteAddress)) || null;

// audit(req, { action, outcome, actor, targetType, targetId, details })
// `details` must never contain secrets (passwords, tokens).
async function audit(req, { action, outcome = 'success', actor, targetType, targetId, details } = {}) {
  try {
    const a = actor || req?.user || null;
    await getDb().prepare(`
      INSERT INTO security_audit_log
        (actor_user_id, actor_email, action, target_type, target_id, ip, user_agent, outcome, details)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(
      a?.id || null, a?.email || null, action,
      targetType || null, targetId != null ? String(targetId) : null,
      clientIp(req), (req?.get?.('user-agent') || '').slice(0, 300) || null,
      outcome, details ? JSON.stringify(details) : null,
    );
  } catch (e) {
    console.error('[Audit] write failed:', e.message);
  }
}

module.exports = { audit, clientIp };
