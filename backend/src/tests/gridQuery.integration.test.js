'use strict';

// Integration test for POST /api/grid/project/:projectId/instances/query
// on the real server, over HTTP with a real login, against an isolated cloned DB.
// Run: node src/tests/gridQuery.integration.test.js

const { makeHarness } = require('./helpers/harness');

const H = makeHarness({ db: 's88_gridtest', port: 3996 });
const { check } = H;
const EMAIL = 'grid-admin@test.local';
const PASSWORD = 'Grid-Test-Passw0rd!x';

async function main() {
  let server;
  try {
    await H.setupDb();
    const cr = H.createAdmin(EMAIL, PASSWORD);
    if (cr.status !== 0) throw new Error('create-admin failed: ' + (cr.stderr || cr.stdout));

    // Two projects so isolation can be proven.
    const [{ id: P1 }] = await H.sql(`INSERT INTO projects (name, comment) VALUES ('__grid_p1', 't') RETURNING id`);
    const [{ id: P2 }] = await H.sql(`INSERT INTO projects (name, comment) VALUES ('__grid_p2', 't') RETURNING id`);
    const [{ id: CTRL }] = await H.sql(
      `INSERT INTO hw_controllers (project_id, t16_controller_tagname) VALUES ($1, 'AS01') RETURNING id`, [P1]);
    // 250 rows in P1: INST_0001..INST_0250, sampling 1010..3500, alternating type, every 5th on AS01.
    await H.sql(
      `INSERT INTO project_instances (project_id, cm_type, instance_name, sampling_time, hw_controller_id)
       SELECT $1, CASE WHEN g % 2 = 0 THEN 'CM_VALVE' ELSE 'CM_TRANS' END,
              'INST_' || lpad(g::text, 4, '0'), (1000 + g * 10)::text,
              CASE WHEN g % 5 = 0 THEN $2::int END
       FROM generate_series(1, 250) g`, [P1, CTRL]);
    await H.sql(`INSERT INTO project_instances (project_id, cm_type, instance_name, sampling_time)
                 VALUES ($1, 'CM_OTHER', 'OTHER_PROJECT_ROW', '1')`, [P2]);

    server = await H.startServer();
    const anon = new H.Client();
    const c = new H.Client();
    check('login', (await c.login(EMAIL, PASSWORD)).status === 200);

    const url = `/api/grid/project/${P1}/instances/query`;
    const q = (body, client = c, u = url) => client.req('POST', u, body);

    check('no session → 401', (await q({}, anon)).status === 401);

    // ── paging ────────────────────────────────────────────────────────────────
    let r = await q({ startRow: 0, endRow: 100, countTotal: true });
    check('first page: 200', r.status === 200, JSON.stringify(r.data));
    check('first page: 100 rows', r.data.rows?.length === 100);
    check('first page: end of data unknown (lastRow null)', r.data.lastRow === null);
    check('first page: totalCount 250', r.data.totalCount === 250);
    check('default order is by id', r.data.rows[0].instanceName === 'INST_0001');
    check('row carries joined controller name', r.data.rows.find((x) => x.instanceName === 'INST_0005')?.controllerName === 'AS01');

    r = await q({ startRow: 200, endRow: 300 });
    check('last page: 50 rows', r.data.rows.length === 50);
    check('last page: lastRow = 250', r.data.lastRow === 250);

    r = await q({ startRow: 5000, endRow: 5100 });
    check('past the end: empty, lastRow = startRow', r.data.rows.length === 0 && r.data.lastRow === 5000);

    // ── isolation ─────────────────────────────────────────────────────────────
    r = await q({ startRow: 0, endRow: 1000, countTotal: true });
    check('other project rows never returned', !r.data.rows.some((x) => x.instanceName === 'OTHER_PROJECT_ROW'));
    check('count is per project', r.data.totalCount === 250);

    // ── sort ──────────────────────────────────────────────────────────────────
    r = await q({ sortModel: [{ colId: 'instanceName', sort: 'desc' }], endRow: 3 });
    check('sort desc', r.data.rows.map((x) => x.instanceName).join() === 'INST_0250,INST_0249,INST_0248');
    r = await q({ sortModel: [{ colId: 'samplingTime', sort: 'desc' }], endRow: 2 });
    check('numeric sort on text column (not lexical)', r.data.rows[0].samplingTime == 3500);

    // ── filters ───────────────────────────────────────────────────────────────
    r = await q({ filterModel: { instanceName: { filterType: 'text', type: 'contains', filter: 'inst_002' } }, countTotal: true });
    check('text contains is case-insensitive (10 rows)', r.data.totalCount === 10 && r.data.rows.length === 10);
    r = await q({ filterModel: { samplingTime: { filterType: 'number', type: 'greaterThan', filter: 3000 } }, countTotal: true });
    check('number filter (50 rows)', r.data.totalCount === 50);
    r = await q({ filterModel: { cmType: { filterType: 'set', values: ['CM_VALVE'] } }, countTotal: true });
    check('set filter (125 rows)', r.data.totalCount === 125 && r.data.rows.every((x) => x.cmType === 'CM_VALVE'));
    r = await q({ filterModel: { controllerName: { filterType: 'text', type: 'equals', filter: 'as01' } }, countTotal: true });
    check('filter on joined column (50 rows)', r.data.totalCount === 50);
    r = await q({ quickFilter: 'INST_0100 valve', countTotal: true });
    check('quick filter AND across words', r.data.totalCount === 1 && r.data.rows[0].instanceName === 'INST_0100');
    r = await q({ advancedFilter: { logic: 'OR', conditions: [
      { colId: 'instanceName', filterType: 'text', type: 'equals', filter: 'INST_0001' },
      { logic: 'AND', conditions: [
        { colId: 'cmType', filterType: 'text', type: 'equals', filter: 'CM_VALVE' },
        { colId: 'samplingTime', filterType: 'number', type: 'greaterThan', filter: 3400 } ] } ] }, countTotal: true });
    check('advanced nested filter (1 + 5 rows)', r.data.totalCount === 1 + 5, `got ${r.data.totalCount}`);

    // ── distinct values ───────────────────────────────────────────────────────
    const dUrl = (qs) => `/api/grid/project/${P1}/instances/distinct?${qs}`;
    r = await c.req('GET', dUrl('col=cmType'));
    check('distinct: type values with counts', r.status === 200 && r.data.values.length === 2
      && r.data.values.every((v) => v.count === 125) && r.data.truncated === false, JSON.stringify(r.data));
    r = await c.req('GET', dUrl('col=instanceName&limit=10'));
    check('distinct: truncated flag when over limit', r.data.values.length === 10 && r.data.truncated === true);
    r = await c.req('GET', dUrl('col=instanceName&search=0250'));
    check('distinct: search narrows', r.data.values.length === 1 && r.data.values[0].value === 'INST_0250');
    r = await c.req('GET', dUrl('col=controllerName'));
    check('distinct: joined column incl. null bucket', r.data.values.some((v) => v.value === 'AS01' && v.count === 50) && r.data.values.some((v) => v.value === null));
    check('distinct: other project values not leaked', !(await c.req('GET', dUrl('col=cmType'))).data.values.some((v) => v.value === 'CM_OTHER'));
    check('distinct: unknown column -> 400', (await c.req('GET', dUrl('col=bogus'))).status === 400);
    check('distinct: unknown param -> 400', (await c.req('GET', dUrl('col=cmType&x=1'))).status === 400);
    check('distinct: limit too big -> 400', (await c.req('GET', dUrl('col=cmType&limit=9999'))).status === 400);
    check('distinct: no session -> 401', (await anon.req('GET', dUrl('col=cmType'))).status === 401);

    // ── hostile input ─────────────────────────────────────────────────────────
    r = await q({ filterModel: { instanceName: { filterType: 'text', type: 'contains', filter: "'; DROP TABLE project_instances; --" } }, countTotal: true });
    check('injection payload value: 200, 0 rows', r.status === 200 && r.data.totalCount === 0);
    check('table still intact', (await H.sql('SELECT count(*)::int n FROM project_instances WHERE project_id = $1', [P1]))[0].n === 250);
    check('unknown column → 400', (await q({ sortModel: [{ colId: 'id; DROP TABLE x', sort: 'asc' }] })).status === 400);
    check('unknown filter column → 400', (await q({ filterModel: { bogus: { filterType: 'text', type: 'contains', filter: 'x' } } })).status === 400);
    check('unknown body key → 400', (await q({ rawSql: 'select 1' })).status === 400);
    check('page too large → 400', (await q({ startRow: 0, endRow: 5000 })).status === 400);
    check('wrong value type → 400', (await q({ startRow: 'a' })).status === 400);
    check('unknown dataset → 404', (await q({}, c, `/api/grid/project/${P1}/users/query`)).status === 404);
    check('bad project id → not 200', (await q({}, c, '/api/grid/project/abc/instances/query')).status !== 200);
  } finally {
    if (server) server.kill();
    await H.dropDb().catch(() => {});
  }
  process.exit(H.summary());
}

main().catch((e) => { console.error(e); H.dropDb().catch(() => {}).finally(() => process.exit(1)); });
