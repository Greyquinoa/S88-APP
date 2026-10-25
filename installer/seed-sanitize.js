// seed-sanitize.js - run by make-seed.ps1 against a SCRATCH copy of the dev DB
// (PG* env vars point at it). Never run this against a real database.
//
//   node seed-sanitize.js --keep "PharmaHub,Other"
//
// Removes every project not in --keep (using the app's own hardDeleteProject cascade),
// then strips everything tied to dev accounts: users, sessions, audit log, project
// membership. Kept projects get owner_id = NULL; the installer's `--create-admin`
// step backfills ownership to the first administrator.
'use strict';
const path = require('path');
const backend = path.join(__dirname, '..', 'backend');
const { initDb, getDb } = require(path.join(backend, 'src', 'db'));
const { hardDeleteProject } = require(path.join(backend, 'src', 'routes', 'projects'));

const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : ''; };
const keep = new Set(arg('--keep').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

(async () => {
  const scratch = process.env.PGDATABASE || '';
  if (!/seed_tmp/.test(scratch)) throw new Error(`refusing to run against "${scratch}" (expected a *seed_tmp* scratch database)`);
  await initDb();
  const db = getDb();

  const projects = await db.prepare('SELECT id, name FROM projects ORDER BY id').all();
  for (const p of projects) {
    if (keep.has(String(p.name).toLowerCase())) { console.log(`keeping project ${p.id} "${p.name}"`); continue; }
    console.log(`removing project ${p.id} "${p.name}"`);
    await hardDeleteProject(p.id);
  }
  const left = await db.prepare('SELECT COUNT(*) AS n FROM projects').get();
  if (keep.size && Number(left.n) !== keep.size) throw new Error(`expected ${keep.size} kept project(s), found ${left.n}`);

  await db.prepare('UPDATE projects SET owner_id = NULL, deleted_at = NULL').run();
  for (const t of ['sessions', 'project_members', 'security_audit_log', 'users']) {
    const r = await db.prepare(`DELETE FROM ${t}`).run();
    console.log(`cleared ${t}: ${r.rowCount} row(s)`);
  }
  process.exit(0);
})().catch((e) => { console.error('seed-sanitize failed:', e.message); process.exit(1); });
