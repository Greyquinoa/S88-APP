#!/usr/bin/env node
// Timing harness for the grid query endpoint at scale.
//   PGDATABASE=<throwaway db> node scripts/perf-grid-query.js [rows=1000000] [--explain]
// Seeds `rows` instances into one project of a THROWAWAY database, then times
// typical grid requests through the real builder + runner. Refuses to run
// unless the database name looks disposable, so it cannot bloat dev data.
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { initDb, getDb } = require('../src/db');
const { DATASETS } = require('../src/services/gridQuery/datasets');
const { buildQuery } = require('../src/services/gridQuery/builder');
const { runGridQuery } = require('../src/services/gridQuery/run');

const ROWS = Number(process.argv.find((a) => /^\d+$/.test(a))) || 1_000_000;
const EXPLAIN = process.argv.includes('--explain');
const DB = process.env.PGDATABASE || '';

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function main() {
  if (!/(test|perf|tpl|scratch)/i.test(DB)) {
    console.error(`Refusing to run on database '${DB}': name must contain test/perf/tpl/scratch.`);
    process.exit(2);
  }
  await initDb();
  const db = getDb();

  const name = `__perf_${ROWS}`;
  let proj = await db.prepare('SELECT id FROM projects WHERE name = ?').get(name);
  if (!proj) {
    const r = await db.prepare('INSERT INTO projects (name, comment) VALUES (?, ?)').run(name, 'perf');
    proj = { id: r.lastInsertRowid };
  }
  const P = proj.id;
  const have = (await db.prepare('SELECT count(*)::int n FROM project_instances WHERE project_id = ?').get(P)).n;
  if (have < ROWS) {
    console.log(`Seeding ${ROWS - have} rows…`);
    const t = Date.now();
    await db.prepare(`
      INSERT INTO project_instances (project_id, cm_type, instance_name, sampling_time, user_project, source, reconciliation_status)
      SELECT ?::int, (ARRAY['CM_VALVE','CM_TRANS','NIF_C','NIF_LIM','CM_MOTOR'])[1 + g % 5],
             'INST_' || lpad(g::text, 7, '0'), (500 + (g % 40) * 50)::text, 'AS0' || (g % 4),
             CASE WHEN g % 3 = 0 THEN 'imported' ELSE 'manual' END,
             (ARRAY['OK','DUMMY','PENDING','IMPORTED_OK'])[1 + g % 4]
      FROM generate_series(?::int, ?::int) g`).run(P, have + 1, ROWS);
    await db.prepare('ANALYZE project_instances').run();
    console.log(`Seeded in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  }

  const T = (colId, type, filter, ft = 'text') => ({ [colId]: { filterType: ft, type, filter } });
  const scenarios = [
    ['first page, default order', { startRow: 0, endRow: 100 }],
    ['first page + total count', { startRow: 0, endRow: 100, countTotal: true }],
    ['deep page (offset 500,000)', { startRow: Math.floor(ROWS / 2), endRow: Math.floor(ROWS / 2) + 100 }],
    ['sort by name desc', { startRow: 0, endRow: 100, sortModel: [{ colId: 'instanceName', sort: 'desc' }] }],
    ['sort by type, name', { startRow: 0, endRow: 100, sortModel: [{ colId: 'cmType', sort: 'asc' }, { colId: 'instanceName', sort: 'asc' }] }],
    ['text contains (rare, "0012345")', { startRow: 0, endRow: 100, countTotal: true, filterModel: T('instanceName', 'contains', '0012345') }],
    ['text contains (broad, "INST_00")', { startRow: 0, endRow: 100, filterModel: T('instanceName', 'contains', 'INST_00') }],
    ['text startsWith', { startRow: 0, endRow: 100, filterModel: T('instanceName', 'startsWith', 'INST_00123') }],
    ['set filter on type + count', { startRow: 0, endRow: 100, countTotal: true, filterModel: { cmType: { filterType: 'set', values: ['CM_VALVE', 'NIF_C'] } } }],
    ['number filter + sort by number', { startRow: 0, endRow: 100, sortModel: [{ colId: 'samplingTime', sort: 'desc' }], filterModel: T('samplingTime', 'greaterThan', 2000, 'number') }],
    ['quick filter "valve"', { startRow: 0, endRow: 100, quickFilter: 'valve' }],
    ['quick filter rare "0012345"', { startRow: 0, endRow: 100, quickFilter: '0012345' }],
    ['advanced OR/AND tree', { startRow: 0, endRow: 100, advancedFilter: { logic: 'OR', conditions: [
      { colId: 'instanceName', filterType: 'text', type: 'equals', filter: 'INST_0000042' },
      { logic: 'AND', conditions: [{ colId: 'cmType', filterType: 'text', type: 'equals', filter: 'NIF_C' }, { colId: 'samplingTime', filterType: 'number', type: 'greaterThan', filter: 2400 }] }] } }],
  ];

  console.log(`\n${ROWS.toLocaleString()} rows in one project · page size 100 · median of 5 runs (ms)\n`);
  const rows = [];
  for (const [label, body] of scenarios) {
    const times = [];
    let err = '';
    for (let i = 0; i < 5; i++) {
      const t = process.hrtime.bigint();
      try { await runGridQuery(db, 'instances', P, body); }
      catch (e) { err = e.code === '57014' ? 'TIMEOUT' : e.message; break; }
      times.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    rows.push({ scenario: label, 'median ms': err || +median(times).toFixed(1), 'worst ms': err ? '' : +Math.max(...times).toFixed(1) });
    if (EXPLAIN && !err) {
      const q = buildQuery(DATASETS.instances, P, body);
      const plan = await db.prepare(`EXPLAIN ${q.sql}`).all(q.params);
      const text = plan.map((r) => r['QUERY PLAN']).join('\n');
      const seq = /Seq Scan on project_instances/.test(text);
      console.log(`${seq ? 'SEQ ' : 'idx '} ${label}`);
      if (seq) console.log('     ' + text.split('\n').filter((l) => /Seq Scan|Parallel/.test(l)).join('\n     '));
    }
  }
  console.table(rows);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
