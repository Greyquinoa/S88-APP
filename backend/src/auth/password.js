// src/auth/password.js — hashing (argon2id), policy, generation. No custom crypto.
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { requireNative, dataAssetPath } = require('../runtime');
const argon2 = requireNative('argon2'); // native addon: external to the SEA bundle
const { config } = require('./config');

// OWASP minimum is m=19MiB,t=2,p=1; we use more since login volume is tiny.
const OPTS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 };
const secret = () => (config.pepper ? { secret: Buffer.from(config.pepper) } : {});

const hashPassword = (pw) => argon2.hash(pw, { ...OPTS, ...secret() });

async function verifyPassword(hash, pw) {
  try { return await argon2.verify(hash, pw, secret()); } catch { return false; }
}

// Hash of a random value, compared against when the email is unknown so the
// response time does not reveal which emails exist.
let _dummy;
async function dummyHash() {
  if (!_dummy) _dummy = await hashPassword(crypto.randomBytes(16).toString('hex'));
  return _dummy;
}

// Optional offline breached-password list: backend/data/breached-passwords.txt, one per line.
let _breached;
function breachedSet() {
  if (_breached) return _breached;
  _breached = new Set();
  try {
    const f = dataAssetPath('breached-passwords.txt');
    for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) if (l) _breached.add(l.toLowerCase());
  } catch { /* no list installed */ }
  return _breached;
}

// HIBP k-anonymity: only the first 5 hex chars of the SHA-1 leave the server.
async function pwnedOnline(pw) {
  try {
    const sha = crypto.createHash('sha1').update(pw).digest('hex').toUpperCase();
    const res = await fetch(`https://api.pwnedpasswords.com/range/${sha.slice(0, 5)}`, {
      headers: { 'Add-Padding': 'true' }, signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return false;
    const suffix = sha.slice(5);
    return (await res.text()).split('\n').some(l => {
      const [s, n] = l.trim().split(':');
      return s === suffix && Number(n) > 0;
    });
  } catch { return false; } // a network failure must not block admin work
}

// NIST SP 800-63B style: length + blocklist, no complexity rules.
// Returns an error string or null.
async function checkPolicy(pw, { email, displayName } = {}) {
  if (typeof pw !== 'string') return 'Password is required.';
  if (pw.length < config.passwordMinLength) return `Password must be at least ${config.passwordMinLength} characters.`;
  if (pw.length > config.passwordMaxLength) return `Password must be at most ${config.passwordMaxLength} characters.`;
  const lower = pw.toLowerCase();
  if (breachedSet().has(lower)) return 'This password appears in a list of breached passwords. Choose another.';
  if (config.hibpEnabled && await pwnedOnline(pw)) return 'This password has appeared in a data breach. Choose another.';
  return null;
}

// CSPRNG password: 20 chars from an unambiguous alphabet (~115 bits).
function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 20; i++) out += alphabet[crypto.randomInt(alphabet.length)];
  return out;
}

module.exports = { hashPassword, verifyPassword, dummyHash, checkPolicy, generatePassword };
