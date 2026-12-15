'use strict';

// Full authorization matrix over EVERY route in src/routes/*.js (enumerated from source +
// the mounts in server.js, so a newly added route is covered automatically).
//
//  A. In-process guard matrix (owner / other user / admin / owner-after-soft-delete).
//     - every route must have an access rule (none may fail closed with "no rule")
//     - routes that are open to any signed-in user must be in EXPECTED_OPEN below:
//       adding an open route forces a conscious decision (this test fails until you do)
//  B. Over HTTP on the real server:
//     - no session → 401 on every route
//     - other user → 404 on every project-scoped route, 403 on every /api/admin route
//
// Runs on an isolated cloned DB (see helpers/harness.js).
// Run: node src/tests/authzMatrix.test.js   (or: npm run test:authz-matrix)

const fs = require('fs');
const path = require('path');
const { makeHarness } = require('./helpers/harness');

const H = makeHarness({ db: 's88_matrixtest', port: 3995 });
const { check } = H;
process.env.PGDATABASE = H.db;           // the in-process guard must hit the clone, not the dev DB

const SRC = path.join(__dirname, '..');

// Routes that ANY signed-in user may call (shared reference data / handler-filtered lists).
// Reviewed; anything new that shows up as open must be added here on purpose.
const EXPECTED_OPEN = new Set([
  // handler-scoped lists/creates (the handler filters by the signed-in user)
  'GET /api/projects', 'POST /api/projects', 'GET /api/io/imports/latest',
  // Save As without a sourceProjectId (never-saved project); with one, the guard
  // authorises against the source project. The handler enforces name ownership.
  'POST /api/projects/save-as',
  'GET /api/generate/history', 'GET /api/generate/history/:id',
  // shared reference data
  'GET /api/io/hierarchy-levels', 'GET /api/valve-commands', 'PUT /api/valve-commands',
  // SHARED HARDWARE CATALOGUE / TEMPLATES: any signed-in user may view and create/edit.
  // DELETE is admin-only (see EXPECTED_ADMIN_ONLY).
  'GET /api/hw-config/utils/hex-to-ip',
  'GET /api/hw-config/signal-types', 'POST /api/hw-config/signal-types',
  'GET /api/hw-config/module-templates', 'POST /api/hw-config/module-templates',
  'GET /api/hw-config/module-templates/:id/usage',
  'POST /api/hw-config/module-templates/parse-cfg', 'POST /api/hw-config/module-templates/bulk-upsert',
  'GET /api/hw-config/hardware-resolution', 'POST /api/hw-config/hardware-resolution',
  'GET /api/hw-config/hardware-resolution/export',
  'POST /api/hw-config/hardware-resolution/import',
  'GET /api/hw-config/slot-compat', 'POST /api/hw-config/slot-compat',
  'GET /api/hw-config/catalogue/export', 'POST /api/hw-config/catalogue/import/preview',
  'POST /api/hw-config/catalogue/import/commit',
  'GET /api/hw-config/station-auto-slots', 'GET /api/hw-config/station-auto-slots/:orderNo',
  'POST /api/hw-config/station-auto-slots', 'PUT /api/hw-config/station-auto-slots/:orderNo',
  'POST /api/hw-config/station-auto-slots/from-cfg',
  'GET /api/hw-config/slot-default-subslots/:orderNo', 'PUT /api/hw-config/slot-default-subslots/:orderNo',
  'GET /api/module-parameters/templates/:id', 'GET /api/module-parameters/templates/:id/grouped',
  'GET /api/module-parameters/templates/:id/export-cfg',
  'GET /api/module-parameters/templates/:id/channels/:channelNo', 'GET /api/module-parameters/by-name/:paramName',
  'PATCH /api/module-parameters/templates/:id/channel-param', 'PATCH /api/module-parameters/templates/:id/module-param',
  'PATCH /api/module-parameters/templates/:id/visibility',
]);

// Shared-catalogue deletes: a regular user gets 403, only an admin may delete. Any new DELETE
// under the shared prefixes lands here automatically (access.js `sharedData`), so it must be listed.
const EXPECTED_ADMIN_ONLY = new Set([
  'DELETE /api/hw-config/module-templates/:id',
  'DELETE /api/hw-config/hardware-resolution/:id',
  'DELETE /api/hw-config/slot-compat',
  'DELETE /api/hw-config/station-auto-slots/:orderNo',
]);

// ── Route enumeration ─────────────────────────────────────────────────────────
function enumerateRoutes() {
  const server = fs.readFileSync(path.join(SRC, 'server.js'), 'utf8');
  const requires = {};
  for (const m of server.matchAll(/const\s+(\w+)\s*=\s*require\('\.\/routes\/(\w+)'\)/g)) requires[m[1]] = m[2];
  const mounts = [];
  for (const m of server.matchAll(/app\.use\(\s*'(\/api[^']*)'\s*,([^)]*)\)/g)) {
    const last = m[2].split(',').map(s => s.trim()).filter(Boolean).pop();
    if (requires[last]) mounts.push({ prefix: m[1], file: requires[last] });
  }
  const routes = [];
  let expected = 0;
  for (const { prefix, file } of mounts) {
    const src = fs.readFileSync(path.join(SRC, 'routes', `${file}.js`), 'utf8');
    expected += (src.match(/router\.(get|post|put|patch|delete)\(/g) || []).length;
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g)) {
      const sub = m[3] === '/' ? '' : m[3];
      routes.push({ method: m[1].toUpperCase(), pattern: `${prefix}${sub}`, file });
    }
  }
  return { routes, expected, mounts };
}

// ── Fixtures ──────────────────────────────────────────────────────────────────
async function buildFixtures(pid) {
  const one = async (q, p) => (await H.sql(q, p))[0].id;
  const f = { pid };
  f.io   = await one(`INSERT INTO io_imports (project_id, file_name) VALUES ($1,'f.xlsx') RETURNING id`, [pid]);
  f.eph  = await one(`INSERT INTO eph_em_imports (project_id, file_name) VALUES ($1,'f.xlsx') RETURNING id`, [pid]);
  f.hw   = await one(`INSERT INTO hw_imports (project_id) VALUES ($1) RETURNING id`, [pid]);
  f.sfc  = await one(`INSERT INTO sfc_imports (project_id, file_name) VALUES ($1,'f.xml') RETURNING id`, [pid]);
  f.ctrl = await one(`INSERT INTO hw_controllers (project_id) VALUES ($1) RETURNING id`, [pid]);
  f.fb   = await one(`INSERT INTO hw_fieldbuses (hw_controller_id) VALUES ($1) RETURNING id`, [f.ctrl]);
  f.inst = await one(`INSERT INTO project_instances (project_id, cm_type, instance_name) VALUES ($1,'T','I1') RETURNING id`, [pid]);
  f.sig  = await one(`INSERT INTO signal_mappings (project_id, instance_name, block_name, var_name, signal_tag) VALUES ($1,'I1','B','V','T') RETURNING id`, [pid]);
  const cm = await one(`INSERT INTO lib_cm_types (name, project_id) VALUES ('T',$1) RETURNING id`, [pid]);
  f.ioc  = await one(`INSERT INTO lib_io_connections (cm_type_id, block_name, var_name) VALUES ($1,'B','V') RETURNING id`, [cm]);
  f.phase = await one(`INSERT INTO sfc_equipment_phases (project_id, folder_id, name, phase_json) VALUES ($1,'F','P','{}') RETURNING id`, [pid]);
  return f;
}

// Which fixture an :id-style parameter refers to, by route.
function concretize(pattern, fx) {
  const idFor = [
    [/^\/api\/projects\/:id/, fx.pid], [/^\/api\/hw-config\/project\/:id/, fx.pid], [/^\/api\/io\/imports\/:id/, fx.io],
    [/^\/api\/eph-em\/imports\/:id/, fx.eph], [/^\/api\/hw-config\/imports\/:id/, fx.hw],
    [/^\/api\/hw-controllers\/:id/, fx.ctrl], [/^\/api\/hw-fieldbuses\/:id/, fx.fb],
    [/^\/api\/mrp\/:importId/, fx.hw],    [/^\/api\/sfc-import\/phases\/:phaseId/, fx.phase], [/^\/api\/signal-mappings\/:id/, fx.sig],
    [/^\/api\/io-connections\/:id/, fx.ioc], [/^\/api\/reconciliation\/instances\/:id/, fx.inst],
  ];
  const special = { projectId: fx.pid, instanceName: 'I1', userProjectName: 'AS01', deviceId: '1', cmTypeId: '1', orderNo: 'X' };
  const base = (idFor.find(([re]) => re.test(pattern)) || [null, 1])[1];
  return pattern.replace(/:(\w+)/g, (_m, name) => String(special[name] ?? base));
}

// ── In-process guard call ─────────────────────────────────────────────────────
async function runGuard(accessGuard, user, method, url, fx) {
  const u = new URL(url, 'http://x');
  const query = { projectId: String(fx.pid), controllerId: String(fx.ctrl) };
  const body = method === 'GET' ? undefined : {
    projectId: fx.pid, importId: fx.io, projectName: 'Alice Plant', instanceIds: [fx.inst],
    hw_controller_id: fx.ctrl,
  };
  return new Promise((resolve) => {
    const req = { user, method, path: u.pathname.replace(/^\/api/, ''), originalUrl: url, query, body,
                  get: () => undefined, ip: '127.0.0.1', socket: {} };
    const res = { status(c) { this.code = c; return this; }, json(o) { resolve({ status: this.code, body: o }); } };
    accessGuard(req, res, (e) => resolve(e ? { status: 'error', body: String(e) } : { status: 'next' }));
  });
}

(async () => {
  const A = { email: 'admin@matrix.local', password: 'correct horse battery staple' };
  const PW = 'long matrix test passphrase';
  let server, pool;
  try {
    await H.setupDb();
    const ca = H.createAdmin(A.email, A.password);
    if (ca.status !== 0) throw new Error('create-admin failed: ' + ca.stderr);
    server = await H.startServer();

    // Users + a project owned by alice, created through the real API.
    const admin = new H.Client(); await admin.login(A.email, A.password);
    await admin.req('POST', '/api/admin/users', { email: 'alice@m.local', password: PW + ' A' });
    await admin.req('POST', '/api/admin/users', { email: 'bob@m.local', password: PW + ' B' });
    const alice = new H.Client(), bob = new H.Client(), anon = new H.Client();
    await alice.login('alice@m.local', PW + ' A'); await bob.login('bob@m.local', PW + ' B');
    const pid = (await alice.req('POST', '/api/projects', { name: 'Alice Plant' })).data.id;
    const fx = await buildFixtures(pid);

    const U = {};
    for (const [k, e] of [['alice', 'alice@m.local'], ['bob', 'bob@m.local'], ['admin', A.email]]) {
      const r = (await H.sql('SELECT id, role FROM users WHERE email=$1', [e]))[0];
      U[k] = { id: r.id, role: r.role, email: e };
    }

    // In-process guard against the clone DB.
    const { initDb } = require('../db');
    pool = await initDb();
    const { accessGuard } = require('../auth/access');

    const { routes, expected } = enumerateRoutes();

    console.log(`\nRoute enumeration\n`);
    check(`found ${routes.length} routes`, routes.length > 250);
    check('enumeration saw every router.<verb>() call (none silently skipped)', routes.length === expected, `(routes ${routes.length}, calls ${expected})`);

    console.log('\nA. Guard matrix (owner / other user / admin / owner after soft delete)\n');
    const rows = [];
    for (const r of routes) {
      const url = concretize(r.pattern, fx);
      if (/^\/api\/(auth|admin)/.test(r.pattern)) { rows.push({ ...r, url }); continue; }   // middleware-enforced; see part B
      rows.push({
        ...r, url,
        alice: await runGuard(accessGuard, U.alice, r.method, url, fx),
        bob:   await runGuard(accessGuard, U.bob,   r.method, url, fx),
        admin: await runGuard(accessGuard, U.admin, r.method, url, fx),
      });
    }
    const key = (r) => `${r.method} ${r.pattern}`;
    const skipAdminAuth = (r) => /^\/api\/(auth|admin)\b/.test(r.pattern);   // enforced by middleware, part B
    const guarded = rows.filter(r => !skipAdminAuth(r));

    const isNoRule = (x) => x.status === 'error' || (x.status === 403 && x.body?.code !== 'forbidden_admin_only');
    const noRule = guarded.filter(r => [r.alice, r.bob, r.admin].some(isNoRule));
    check('every route has an access rule (none fails closed / errors)', noRule.length === 0, noRule.slice(0, 5).map(key).join('; '));
    check('admin passes the guard on every route', guarded.every(r => r.admin.status === 'next'));
    const bobOpen = guarded.filter(r => r.bob.status === 'next');
    const unexpectedOpen = bobOpen.filter(r => !EXPECTED_OPEN.has(key(r)));
    const staleOpen = [...EXPECTED_OPEN].filter(k => !bobOpen.some(r => key(r) === k));
    check('routes open to any signed-in user are exactly the reviewed list', unexpectedOpen.length === 0 && staleOpen.length === 0,
      `\n      unexpectedly open: ${unexpectedOpen.map(key).join(' | ') || '-'}\n      stale entries: ${staleOpen.join(' | ') || '-'}`);
    if (process.env.PRINT_OPEN) console.log(bobOpen.map(r => `  '${key(r)}',`).join('\n'));

    const adminOnly = guarded.filter(r => r.bob.status === 403);
    const unexpectedAdminOnly = adminOnly.filter(r => !EXPECTED_ADMIN_ONLY.has(key(r)));
    const missingAdminOnly = [...EXPECTED_ADMIN_ONLY].filter(k => !adminOnly.some(r => key(r) === k));
    check('admin-only (delete) routes are exactly the reviewed list', unexpectedAdminOnly.length === 0 && missingAdminOnly.length === 0,
      `
      unexpected: ${unexpectedAdminOnly.map(key).join(' | ') || '-'}
      missing: ${missingAdminOnly.join(' | ') || '-'}`);
    check('project owner (regular user) is also refused on admin-only deletes', adminOnly.every(r => r.alice.status === 403));
    check('admin passes on every admin-only delete', adminOnly.every(r => r.admin.status === 'next'));

    const scoped = guarded.filter(r => !EXPECTED_OPEN.has(key(r)) && !EXPECTED_ADMIN_ONLY.has(key(r)));
    check(`other user → 404 on all ${scoped.length} project-scoped routes`, scoped.every(r => r.bob.status === 404),
      scoped.filter(r => r.bob.status !== 404).slice(0, 5).map(key).join('; '));
    check('owner passes the guard on all project-scoped routes', scoped.every(r => r.alice.status === 'next'),
      scoped.filter(r => r.alice.status !== 'next').slice(0, 5).map(r => `${key(r)}→${r.alice.status}`).join('; '));

    await H.sql('UPDATE projects SET deleted_at = NOW() WHERE id=$1', [pid]);
    let ownerBlocked = 0, adminStill = 0;
    for (const r of scoped) {
      if ((await runGuard(accessGuard, U.alice, r.method, r.url, fx)).status === 404) ownerBlocked++;
      if ((await runGuard(accessGuard, U.admin, r.method, r.url, fx)).status === 'next') adminStill++;
    }
    check('owner gets 404 everywhere once the project is soft-deleted', ownerBlocked === scoped.length, `(${ownerBlocked}/${scoped.length})`);
    check('admin can still reach every route of a soft-deleted project', adminStill === scoped.length);
    await H.sql('UPDATE projects SET deleted_at = NULL WHERE id=$1', [pid]);

    console.log('\nB. Over HTTP on the real server\n');
    const http = async (client, r, body) => client.req(r.method, `${r.url}${r.url.includes('?') ? '&' : '?'}projectId=${pid}&controllerId=${fx.ctrl}`,
      r.method === 'GET' ? undefined : (body ?? {}));
    const publicRoutes = new Set(['POST /api/auth/login']);
    const all = rows.filter(r => !publicRoutes.has(key(r)));

    let badAnon = [];
    for (const r of all) { const x = await http(anon, r); if (x.status !== 401) badAnon.push(`${key(r)}→${x.status}`); }
    check(`no session → 401 on all ${all.length} routes`, badAnon.length === 0, badAnon.slice(0, 5).join('; '));

    const adminRoutes = all.filter(r => /^\/api\/admin\b/.test(r.pattern));
    let badAdmin = [];
    for (const r of adminRoutes) { const x = await http(bob, r); if (x.status !== 403) badAdmin.push(`${key(r)}→${x.status}`); }
    check(`regular user → 403 on all ${adminRoutes.length} admin routes`, badAdmin.length === 0, badAdmin.slice(0, 5).join('; '));

    const adminOnlyHttp = all.filter(r => EXPECTED_ADMIN_ONLY.has(key(r)));
    let badDel = [];
    for (const r of adminOnlyHttp) { const x = await http(bob, r); if (x.status !== 403) badDel.push(`${key(r)}→${x.status}`); }
    check(`regular user → 403 over HTTP on all ${adminOnlyHttp.length} shared-catalogue deletes`, badDel.length === 0 && adminOnlyHttp.length > 0, badDel.join('; '));
    check('delete refusals are audited', (await H.sql(`SELECT COUNT(*)::int AS n FROM security_audit_log WHERE action='authz.denied' AND target_id LIKE 'DELETE /hw-config/%'`))[0].n >= adminOnlyHttp.length);
    check('shared catalogue is still viewable by a regular user', (await bob.req('GET', '/api/hw-config/module-templates')).status === 200);
    check('shared catalogue can still be edited/created by a regular user (not blocked by the guard)', (await bob.req('POST', '/api/hw-config/signal-types', {})).status !== 403);

    const httpScoped = scoped.filter(r => !/^\/api\/(auth|admin)\b/.test(r.pattern));
    let badScoped = [];
    for (const r of httpScoped) { const x = await http(bob, r, {
      projectId: pid, importId: fx.io, projectName: 'Alice Plant', instanceIds: [fx.inst], hw_controller_id: fx.ctrl }); if (x.status !== 404) badScoped.push(`${key(r)}→${x.status}`); }
    check(`other user → 404 over HTTP on all ${httpScoped.length} project-scoped routes`, badScoped.length === 0, badScoped.slice(0, 5).join('; '));

    const after = await H.sql('SELECT COUNT(*)::int AS n FROM projects WHERE id=$1 AND deleted_at IS NULL', [pid]);
    check('no hostile request changed the owner\'s project', after[0].n === 1);
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server?.kill();
    await pool?.end().catch(() => {});   // close before DROP DATABASE ... FORCE
    await new Promise(r => setTimeout(r, 500));
    await H.dropDb().catch(() => {});
  }
  process.exit(H.summary() || process.exitCode || 0);
})();
