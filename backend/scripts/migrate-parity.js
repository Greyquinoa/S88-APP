#!/usr/bin/env node
// Forward + reversible migrations for the enterprise-parity work.
//   node scripts/migrate-parity.js status
//   node scripts/migrate-parity.js up              apply all pending
//   node scripts/migrate-parity.js down [n]        revert the last n (default 1)
// Files: migrations/enterprise-parity/NNN_name.up.sql + NNN_name.down.sql
// Applied names are recorded in parity_migrations. Each file runs in one
// transaction. Connection comes from the usual PG* env vars (backend/.env).
'use strict';
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Client } = require('pg');

const DIR = path.join(__dirname, '..', 'migrations', 'enterprise-parity');

function listMigrations() {
  const names = new Set();
  for (const f of fs.readdirSync(DIR)) {
    const m = /^(\d{3}_[a-z0-9_]+)\.(up|down)\.sql$/.exec(f);
    if (m) names.add(m[1]);
  }
  return [...names].sort().map((name) => {
    const up = path.join(DIR, `${name}.up.sql`);
    const down = path.join(DIR, `${name}.down.sql`);
    if (!fs.existsSync(up) || !fs.existsSync(down)) {
      throw new Error(`Migration ${name} must have both .up.sql and .down.sql`);
    }
    return { name, up, down };
  });
}

async function main() {
  const [cmd = 'status', arg] = process.argv.slice(2);
  const client = new Client({
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT) || 5432,
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || '',
    database: process.env.PGDATABASE || 's88_app',
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
  });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS parity_migrations (
      name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const applied = new Set((await client.query('SELECT name FROM parity_migrations')).rows.map((r) => r.name));
    const all = listMigrations();

    const run = async (file, sql2) => {
      await client.query('BEGIN');
      try {
        await client.query(fs.readFileSync(file, 'utf8'));
        await client.query(sql2.text, sql2.values);
        await client.query('COMMIT');
      } catch (e) { await client.query('ROLLBACK'); throw e; }
    };

    if (cmd === 'status') {
      for (const m of all) console.log(`${applied.has(m.name) ? 'applied ' : 'pending '} ${m.name}`);
    } else if (cmd === 'up') {
      const todo = all.filter((m) => !applied.has(m.name));
      for (const m of todo) {
        await run(m.up, { text: 'INSERT INTO parity_migrations (name) VALUES ($1)', values: [m.name] });
        console.log(`applied ${m.name}`);
      }
      if (!todo.length) console.log('nothing to apply');
    } else if (cmd === 'down') {
      const n = Math.max(1, Number(arg) || 1);
      const todo = all.filter((m) => applied.has(m.name)).reverse().slice(0, n);
      for (const m of todo) {
        await run(m.down, { text: 'DELETE FROM parity_migrations WHERE name = $1', values: [m.name] });
        console.log(`reverted ${m.name}`);
      }
      if (!todo.length) console.log('nothing to revert');
    } else {
      throw new Error(`Unknown command '${cmd}' (use status | up | down [n])`);
    }
  } finally { await client.end(); }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
