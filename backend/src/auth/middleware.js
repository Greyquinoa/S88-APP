// src/auth/middleware.js — session attach, auth/admin gates, CSRF + Origin checks.
'use strict';
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { config } = require('./config');
const { lookupSession, clearCookie } = require('./sessions');
const { audit } = require('./audit');

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

// Attaches req.user / req.session when a valid session cookie is present.
async function attachSession(req, _res, next) {
  try {
    const found = await lookupSession(req.cookies?.[config.cookieName]);
    if (found) { req.user = found.user; req.session = found.session; }
    next();
  } catch (e) { next(e); }
}

// Deny by default: anything mounted after this needs a session.
function requireAuth(req, res, next) {
  if (req.user) return next();
  if (req.cookies?.[config.cookieName]) clearCookie(res);
  res.status(401).json({ error: 'Authentication required', code: 'unauthenticated' });
}

async function requireAdmin(req, res, next) {
  if (req.user?.role === 'admin') return next();
  await audit(req, { action: 'authz.denied', outcome: 'failure', targetType: 'route', targetId: `${req.method} ${req.originalUrl.split('?')[0]}` });
  res.status(403).json({ error: 'Administrator access required', code: 'forbidden' });
}

// Origin/Host check for state-changing requests (defence in depth on top of SameSite).
function originCheck(req, res, next) {
  if (SAFE.has(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();           // non-browser clients / same-origin older browsers
  try {
    const o = new URL(origin);
    if (o.host === req.get('host') || config.allowedOrigins.includes(o.origin)) return next();
  } catch { /* fall through */ }
  res.status(403).json({ error: 'Cross-origin request rejected', code: 'bad_origin' });
}

// Synchronizer-token CSRF: the token lives in the server-side session and must be
// echoed in X-CSRF-Token on every state-changing request.
function csrfCheck(req, res, next) {
  if (SAFE.has(req.method)) return next();
  const sent = req.get('x-csrf-token');
  const want = req.session?.csrf;
  if (sent && want && sent.length === want.length &&
      crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(want))) return next();
  res.status(403).json({ error: 'Invalid or missing CSRF token', code: 'bad_csrf' });
}

// Stricter limit for multipart uploads (heavy parsing): per signed-in user.
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.UPLOAD_RATE_LIMIT) || 60,
  standardHeaders: true, legacyHeaders: false,
  skip: (req) => !/^multipart\/form-data/i.test(req.get('content-type') || ''),
  keyGenerator: (req) => `upload:${req.user?.id || 'anon'}`,
  validate: { keyGeneratorIpFallback: false },
  handler: (_req, res) => res.status(429).json({ error: 'Too many uploads. Try again later.', code: 'rate_limited' }),
});

module.exports = { uploadLimiter, attachSession, requireAuth, requireAdmin, originCheck, csrfCheck };
