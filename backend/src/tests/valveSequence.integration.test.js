'use strict';

// End-to-end test for valve sequencing (IEMT_SEQ) on the real server over HTTP,
// against an isolated cloned DB (never the dev DB itself).
// Covers: migration, save/load of steps + flags, server-side validation,
// library limits, generation with and without IEMT_SEQ.
// Run: node src/tests/valveSequence.integration.test.js

const { makeHarness } = require('./helpers/harness');

const H = makeHarness({ db: 's88_seqtest', port: 3995 });
const { check } = H;
const EMAIL = 'seq-admin@test.local';
const PASSWORD = 'Seq-Test-Passw0rd!x';
const PROJECT = '__seq_p1';

const COLUMNS = ['XV101', 'XV102', 'XV103', 'XV104', 'XV105'];
const composite = (over = {}) => ({
  name: '__SEQ_MTX', description: 't', is_matrix: true,
  members: [{ cm_type_name: 'IEMT_MTX', hierarchy_folder: '', scope: 'unit', roles: {} }],
  connections: [],
  matrixColumns: COLUMNS,
  matrixModes: [
    { mode_nr: 1, mode_name: 'Idle', cells: {}, steps: {} },
    { mode_nr: 4, mode_name: 'Fill', cells: Object.fromEntries(COLUMNS.map(c => [c, 101])),
      steps: { XV101: 1, XV102: 2, XV103: 3, XV104: 4, XV105: 5 } },
  ],
  seq_enabled: true, seq_allow_parallel: false, seq_gaps_error: false,
  ...over,
});

async function main() {
  let server;
  try {
    await H.setupDb();
    const cr = H.createAdmin(EMAIL, PASSWORD);
    if (cr.status !== 0) throw new Error('create-admin failed: ' + (cr.stderr || cr.stdout));
    const [{ id: P1 }] = await H.sql(`INSERT INTO projects (name, comment) VALUES ($1, 't') RETURNING id`, [PROJECT]);

    server = await H.startServer();
    const c = new H.Client();
    check('login', (await c.login(EMAIL, PASSWORD)).status === 200);

    const cols = (await H.sql(`SELECT column_name FROM information_schema.columns WHERE table_name = 'composite_cm_types'`)).map(r => r.column_name);
    check('migration: seq flag columns exist', ['seq_enabled', 'seq_allow_parallel', 'seq_gaps_error'].every(x => cols.includes(x)));
    const steps = await H.sql(`SELECT to_regclass('composite_matrix_steps') AS t`);
    check('migration: composite_matrix_steps table exists', !!steps[0].t);

    const base = `/api/projects/${P1}/composite-cm-types`;

    // ── create + read back ───────────────────────────────────────────────────
    let r = await c.req('POST', base, composite());
    check('create matrix composite with sequence: 201', r.status === 201, JSON.stringify(r.data));
    const id = r.data.id;
    r = await c.req('GET', `${base}/${id}`);
    const m4 = r.data.matrixModes?.find(m => m.mode_nr === 4);
    check('GET returns seq flags', r.data.seq_enabled === true && r.data.seq_allow_parallel === false);
    check('GET returns steps for mode 4', JSON.stringify(m4?.steps) === JSON.stringify({ XV101: 1, XV102: 2, XV103: 3, XV104: 4, XV105: 5 }), JSON.stringify(m4?.steps));
    check('GET returns empty steps for mode 1', JSON.stringify(r.data.matrixModes.find(m => m.mode_nr === 1).steps) === '{}');
    check('GET returns matrix cells unchanged', m4.cells.XV101 === 101);
    check('GET returns seqLimits object', r.data.seqLimits && 'maxModeSlots' in r.data.seqLimits, JSON.stringify(r.data.seqLimits));

    // ── server-side validation ───────────────────────────────────────────────
    const dup = composite();
    dup.matrixModes[1].steps = { XV101: 1, XV102: 1 };
    r = await c.req('PUT', `${base}/${id}`, dup);
    check('duplicate steps rejected: 400', r.status === 400, JSON.stringify(r.data));
    check('error names mode and valves', /Mode 4: step 1 is assigned to XV101 and XV102/.test(r.data.error || ''));
    check('issues carry field refs', r.data.issues?.[0]?.valves?.some(v => v.field === 'Mode04.RCM01'));
    r = await c.req('PUT', `${base}/${id}`, { ...dup, seq_allow_parallel: true });
    check('duplicate steps accepted with allow parallel', r.status === 200, JSON.stringify(r.data));
    r = await c.req('PUT', `${base}/${id}`, { ...dup, seq_enabled: false });
    check('invalid steps accepted while sequencing is disabled', r.status === 200);

    const gap = composite();
    gap.matrixModes[1].steps = { XV101: 1, XV102: 2, XV103: 4 };
    r = await c.req('PUT', `${base}/${id}`, gap);
    check('gap is only a warning by default: 200', r.status === 200);
    r = await c.req('PUT', `${base}/${id}`, { ...gap, seq_gaps_error: true });
    check('gap rejected when gaps are errors: 400', r.status === 400 && /gap/.test(r.data.error || ''));

    // Library limit: a library IEMT_MTX block with Mode01..Mode03 → mode 4 has no slot
    const [{ id: CM }] = await H.sql(`INSERT INTO lib_cm_types (project_id, name, cm_type, comment, sampling_time) VALUES ($1, 'IEMT_MTX', 'ControlModule', '', '100') RETURNING id`, [P1]);
    const [{ id: BLK }] = await H.sql(`INSERT INTO lib_blocks (cm_type_id, name, comment, optional, sort_order) VALUES ($1, 'IEMT_MTX', '', false, 0) RETURNING id`, [CM]);
    for (const [i, n] of ['Mode01', 'Mode02', 'Mode03', 'Mtx', 'MtxIn'].entries()) {
      await H.sql(`INSERT INTO lib_variables (block_id, lib_id, name, dir, dtype, sort_order) VALUES ($1, $2, $3, 'VarInput', 'Structure', $4)`, [BLK, `L${i}`, n, i]);
    }
    r = await c.req('GET', `${base}/${id}`);
    check('limits read from library IEMT_MTX block', r.data.seqLimits.maxModeSlots === 3 && r.data.seqLimits.source === 'IEMT_MTX', JSON.stringify(r.data.seqLimits));
    r = await c.req('PUT', `${base}/${id}`, composite());
    check('mode beyond library slots rejected: 400', r.status === 400 && /no slot Mode04/.test(r.data.error || ''), JSON.stringify(r.data));
    await H.sql(`INSERT INTO lib_variables (block_id, lib_id, name, dir, dtype, sort_order) VALUES ($1, 'L9', 'Mode05', 'VarInput', 'Structure', 9)`, [BLK]);

    // ── generation ───────────────────────────────────────────────────────────
    r = await c.req('PUT', `${base}/${id}`, composite());
    check('valid sequence saved', r.status === 200, JSON.stringify(r.data));
    const genBody = { projectName: PROJECT, instances: [{ cmType: '__SEQ_MTX', instanceName: 'UNIT1_MTX', compositeId: id, samplingTime: '100' }] };
    r = await c.req('POST', '/api/generate', genBody);
    check('generate: 200', r.status === 200, JSON.stringify(r.data).slice(0, 400));
    const xml = r.data.outputs?.[0]?.xml || '';
    const seqPart = xml.slice(xml.indexOf('Name="IEMT_SEQ"'));
    check('XML contains IEMT_SEQ block', xml.includes('<PlantHierarchyFolder Name="IEMT_SEQ" Type="ControlModule"'));
    check('IEMT_SEQ ProcessTagType', xml.includes('<ProcessTagType>IEMT_MTX\\IEMT_SEQ</ProcessTagType>'));
    check('IEMT_SEQ Mode04 RCM05 = 5', /Name="Mode04"[\s\S]*?Name="RCM05"[\s\S]*?<Value>5<\/Value>/.test(seqPart));
    check('IEMT_SEQ Mode01 written with zeros', /Name="Mode01"[\s\S]*?Name="RCM01"[\s\S]*?<Value>0<\/Value>/.test(seqPart));
    check('response carries sequence summary', r.data.sequenceSummary?.instances?.[0]?.modes === 1 && r.data.sequenceSummary.instances[0].valves === 5, JSON.stringify(r.data.sequenceSummary));

    r = await c.req('PUT', `${base}/${id}`, composite({ seq_enabled: false }));
    r = await c.req('POST', '/api/generate', genBody);
    const xmlOff = r.data.outputs?.[0]?.xml || '';
    check('sequencing disabled → no IEMT_SEQ in XML', r.status === 200 && xmlOff.includes('Name="IEMT_MTX"') && !xmlOff.includes('IEMT_SEQ'));
    check('sequencing disabled → no sequenceSummary in response', !('sequenceSummary' in r.data));

    // ── delete cascades steps ────────────────────────────────────────────────
    r = await c.req('DELETE', `${base}/${id}`);
    const left = await H.sql(`SELECT COUNT(*)::int AS n FROM composite_matrix_steps s
      LEFT JOIN composite_matrix_modes m ON m.id = s.mode_id WHERE m.id IS NULL`);
    check('delete leaves no orphan steps', r.status === 200 && left[0].n === 0);
  } catch (e) {
    console.error(e);
    check('unexpected error', false, e.message);
  } finally {
    if (server) server.kill();
    await H.dropDb().catch(() => {});
  }
  process.exit(H.summary());
}

main();
