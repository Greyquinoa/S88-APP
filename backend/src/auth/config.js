// src/auth/config.js — all auth settings in one place. Env-driven, no defaults for secrets.
'use strict';

require('../runtime'); // ensure the .env is loaded before any value below is read
const isProd = process.env.NODE_ENV === 'production';
// An explicit COOKIE_SECURE=true|false wins; otherwise secure in production.
// The installed app runs production mode over plain HTTP on the LAN (COOKIE_SECURE=false)
// unless a TLS certificate is configured.
const cookieSecure = process.env.COOKIE_SECURE === 'true' ||
  (process.env.COOKIE_SECURE !== 'false' && isProd);
const tlsEnabled = !!(process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE);
const int =(v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

const config = {
  isProd,
  tlsEnabled,
  // Optional server-side pepper mixed into every argon2 hash. REQUIRED in production.
  // Changing it invalidates all stored hashes, so treat it like a database key.
  pepper: process.env.AUTH_PEPPER || '',

  // The __Host- prefix is rejected by browsers unless the cookie is Secure.
  cookieName: cookieSecure ? '__Host-s88x_sid' : 's88x_sid',
  cookieSecure,

  idleTimeoutMin:      int(process.env.SESSION_IDLE_MIN, 30),
  absoluteTimeoutHrs:  int(process.env.SESSION_ABSOLUTE_HRS, 12),
  lastSeenThrottleSec: 60,

  maxFailedLogins: int(process.env.LOGIN_MAX_FAILURES, 5),
  lockMinutes:     int(process.env.LOGIN_LOCK_MIN, 15),

  passwordMinLength: int(process.env.PASSWORD_MIN_LENGTH, 3),
  passwordMaxLength: 128,
  hibpEnabled: process.env.HIBP_ENABLED === 'true',

  auditRetentionMonths: int(process.env.AUDIT_RETENTION_MONTHS, 12),
  projectPurgeDays:     int(process.env.PROJECT_PURGE_DAYS, 30),

  // Origins allowed to make state-changing requests in addition to same-origin.
  allowedOrigins: [
    'http://localhost:5173',
    'http://localhost:3000',
    process.env.FRONTEND_URL,
  ].filter(Boolean),
};

// Fail on startup if a required secret is missing; never fall back to a default.
function assertConfig() {
  if (isProd && !config.pepper) {
    throw new Error('AUTH_PEPPER must be set in production (see .env.example)');
  }
}

module.exports = { config, assertConfig };
