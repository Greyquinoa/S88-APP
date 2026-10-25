// src/cli/createAdmin.js — one-time bootstrap of the first administrator.
// Used by scripts/create-admin.js (dev) and `s88x-backend.exe --create-admin` (installer).
//
//   ADMIN_EMAIL / ADMIN_PASSWORD env vars → non-interactive; otherwise prompts.
//   --force → create another admin even if one exists.
//
// No default credentials exist anywhere. Also backfills ownership of pre-auth
// projects (owner_id IS NULL) to the new admin.
'use strict';
const readline = require('readline');
const { initDb, ensureSchema, getDb } = require('../db');
const { ensureAuthSchema } = require('../auth/schema');
const { hashPassword, checkPolicy } = require('../auth/password');
const { config, assertConfig } = require('../auth/config');
const { audit } = require('../auth/audit');

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); else process.stdout.write('*'); };
    }
    rl.question(question, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a); });
  });
}

// Returns a process exit code (0 = ok).
async function createAdmin(argv = process.argv) {
  assertConfig();
  await initDb();
  await ensureSchema();
  await ensureAuthSchema();
  const db = getDb();
  const force = argv.includes('--force');

  const existing = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`).get();
  if (Number(existing.n) > 0 && !force) {
    console.error('An administrator already exists. Use --force to create another.');
    return 1;
  }

  const email = (process.env.ADMIN_EMAIL || await ask('Admin login (email or username, e.g. admin): ')).trim().toLowerCase();
  if (!/^\S{3,254}$/.test(email)) { console.error('Login ID must be 3-254 characters with no spaces.'); return 1; }
  if (await db.prepare('SELECT 1 AS x FROM users WHERE LOWER(email) = ?').get(email)) {
    console.error('A user with that login already exists.'); return 1;
  }

  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = await ask(`Password (min ${config.passwordMinLength} chars): `, { hidden: true });
    const again = await ask('Repeat password: ', { hidden: true });
    if (password !== again) { console.error('Passwords do not match.'); return 1; }
  }
  const problem = await checkPolicy(password, { email });
  if (problem) { console.error(problem); return 1; }

  const row = await db.prepare(`
    INSERT INTO users (email, display_name, password_hash, role) VALUES (?, ?, ?, 'admin') RETURNING id, email
  `).get(email, '', await hashPassword(password));
  const backfilled = await db.prepare('UPDATE projects SET owner_id = ? WHERE owner_id IS NULL').run(row.id);
  await audit(null, { action: 'user.create', actor: row, targetType: 'user', targetId: row.id,
                      details: { via: 'create-admin cli', role: 'admin', projects_backfilled: backfilled.rowCount } });

  console.log(`Administrator created: ${row.email}`);
  if (backfilled.rowCount) console.log(`${backfilled.rowCount} existing project(s) now owned by this admin.`);
  if (process.env.ADMIN_PASSWORD) console.log('Remove ADMIN_PASSWORD from your environment now.');
  return 0;
}

module.exports = { createAdmin };
