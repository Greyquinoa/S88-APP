'use strict';

// Integration tests for login / sessions / authorization / admin features.
// Uses an ISOLATED throwaway database (see helpers/harness.js). Spawns the real server on a spare port.
// Run: node src/tests/auth.test.js   (or: npm run test:auth)

const { makeHarness } = require('./helpers/harness');

const PORT = 3997;
const H = makeHarness({ db: 's88_authtest', port: PORT });
const { check, sql, setupDb, dropDb } = H;
const BASE = H.base;
const Client_ = H.Client;
const ADMIN = { email: 'admin@test.local', password: 'correct horse battery staple' };
const PW = 'another long passphrase 123';

(async () => {
  await setupDb();
  const ca = H.createAdmin(ADMIN.email, ADMIN.password);
  if (ca.status !== 0) { console.error(ca.stdout, ca.stderr); throw new Error('create-admin failed'); }

  const server = await H.startServer();
  try {
    console.log('\nBootstrap\n');
    const again = H.createAdmin('x2@test.local', PW + 'x');
    check('create-admin refuses when an admin exists', again.status !== 0);
    const hashRow = (await sql(`SELECT password_hash FROM users WHERE email=$1`, [ADMIN.email]))[0];
    check('password stored as argon2id hash', hashRow.password_hash.startsWith('$argon2id$'));

    console.log('\nDeny by default\n');
    const anon = new Client_();
    check('health is public', (await anon.req('GET', '/api/healthz')).status === 200);
    for (const [m, u] of [['GET', '/api/projects'], ['GET', '/api/auth/me'], ['GET', '/api/admin/users'], ['GET', '/api/io/imports/latest'], ['POST', '/api/generate'], ['GET', '/api/hw-config/signal-types']]) {
      check(`no session → 401 ${m} ${u}`, (await anon.req(m, u)).status === 401);
    }

    console.log('\nLogin\n');
    const bad1 = await anon.login(ADMIN.email, 'wrong password here');
    const bad2 = await anon.login('nobody@test.local', 'wrong password here');
    check('wrong password → 401 generic', bad1.status === 401 && bad1.data.error === 'Invalid email or password.');
    check('unknown email → identical response', bad2.status === 401 && JSON.stringify(bad1.data) === JSON.stringify(bad2.data));
    const ok = new Client_();
    const lr = await ok.login('  ADMIN@Test.Local ', ADMIN.password);
    check('login works (email trimmed + case-insensitive)', lr.status === 200 && lr.data.user.role === 'admin');
    const ck = lr.setCookie.join(';');
    check('cookie is HttpOnly + SameSite=Lax + Path=/', /HttpOnly/i.test(ck) && /SameSite=Lax/i.test(ck) && /Path=\//i.test(ck));
    check('no password hash in login response', !JSON.stringify(lr.data).includes('argon2'));
    const tokenRow = await sql(`SELECT token_hash FROM sessions`);
    check('only a SHA-256 hash of the token is stored', tokenRow[0].token_hash.length === 64 && !ok.cookie.includes(tokenRow[0].token_hash));
    const admin = ok; // alias

    console.log('\nCSRF / Origin\n');
    check('state change without CSRF token → 403', (await admin.req('POST', '/api/projects', { name: 'csrf-x' }, { 'x-csrf-token': '' })).status === 403);
    check('wrong CSRF token → 403', (await admin.req('POST', '/api/projects', { name: 'csrf-x' }, { 'x-csrf-token': 'nope' })).status === 403);
    check('foreign Origin rejected', (await admin.req('POST', '/api/projects', { name: 'csrf-x' }, { Origin: 'https://evil.example' })).status === 403);
    check('GET works without CSRF header', (await admin.req('GET', '/api/auth/me', undefined, { 'x-csrf-token': '' })).status === 200);

    console.log('\nAdmin: users\n');
    const weak = await admin.req('POST', '/api/admin/users', { email: 'alice@test.local', password: 'ab' });
    check('weak password rejected by policy', weak.status === 400);
    const aliceC = await admin.req('POST', '/api/admin/users', { email: 'alice@test.local', password: PW + 'A', displayName: 'Alice' });
    const bobC = await admin.req('POST', '/api/admin/users', { email: 'bob@test.local', role: 'user' });
    check('admin creates user with password', aliceC.status === 201);
    check('generated password returned once when omitted', bobC.status === 201 && typeof bobC.data.generatedPassword === 'string' && bobC.data.generatedPassword.length >= 16);
    check('duplicate email (any case) → 409', (await admin.req('POST', '/api/admin/users', { email: 'ALICE@test.local' })).status === 409);
    check('unknown fields rejected', (await admin.req('POST', '/api/admin/users', { email: 'c@test.local', isAdmin: true })).status === 400);
    const alice = new Client_(), bob = new Client_();
    const dan = await admin.req('POST', '/api/admin/users', { email: 'dan', password: 'abc' });
    check('plain username + 3-char password accepted', dan.status === 201);
    check('username user can log in', (await new Client_().login('dan', 'abc')).status === 200);
    check('username with a space rejected', (await admin.req('POST', '/api/admin/users', { email: 'da n', password: 'abc' })).status === 400);
    check('alice logs in', (await alice.login('alice@test.local', PW + 'A')).status === 200);
    check('bob logs in with generated password', (await bob.login('bob@test.local', bobC.data.generatedPassword)).status === 200);
    const aliceId = aliceC.data.user.id, bobId = bobC.data.user.id;

    console.log('\nAuthorization matrix\n');
    for (const [m, u] of [['GET', '/api/admin/users'], ['GET', '/api/admin/projects'], ['GET', '/api/admin/audit-log'], ['POST', '/api/admin/users']]) {
      check(`user on admin route → 403 ${m} ${u}`, (await alice.req(m, u, m === 'POST' ? {} : undefined)).status === 403);
    }
    const p = await alice.req('POST', '/api/projects', { name: 'Alice Plant' });
    check('user creates own project', p.status === 200 && p.data.id > 0);
    const pid = p.data.id;
    check('owner_id set to creator', (await sql(`SELECT owner_id FROM projects WHERE id=$1`, [pid]))[0].owner_id === aliceId);
    check('owner opens own project', (await alice.req('GET', `/api/projects/${pid}`)).status === 200);
    const foreign = [
      ['GET', `/api/projects/${pid}`], ['DELETE', `/api/projects/${pid}`],
      ['GET', `/api/projects/${pid}/library/status`], ['GET', `/api/io/project/${pid}/imports`],
      ['GET', `/api/unit-types/project/${pid}/types`], ['GET', `/api/hw-controllers?projectId=${pid}`],
      ['GET', `/api/connections/project/${pid}`], ['GET', `/api/reconciliation/project/${pid}/summary`],
      ['GET', `/api/sfc-import/project/${pid}/imports`], ['GET', `/api/eph-em/project/${pid}/imports`],
      ['GET', `/api/hw-config/project/${pid}/imports`], ['POST', `/api/simit-export/${pid}`],
    ];
    for (const [m, u] of foreign) {
      const r = await bob.req(m, u, m === 'POST' ? {} : undefined);
      check(`other user → 404 ${m} ${u}`, r.status === 404, `(got ${r.status})`);
    }
    console.log('\nProject sharing (admin picks projects per user)\n');
    const pl = await admin.req('GET', `/api/admin/users/${bobId}/projects`);
    check('admin lists projects for a user with flags', pl.status === 200 && pl.data.some(r => r.id === pid && !r.is_member && !r.is_owner));
    check('regular user cannot read/alter memberships', (await alice.req('PUT', `/api/admin/users/${bobId}/projects`, { projectIds: [pid] })).status === 403);
    check('unknown project id rejected', (await admin.req('PUT', `/api/admin/users/${bobId}/projects`, { projectIds: [999999] })).status === 400);
    const grant = await admin.req('PUT', `/api/admin/users/${bobId}/projects`, { projectIds: [pid] });
    check('admin grants bob the project', grant.status === 200, JSON.stringify(grant.data));
    check('member opens the shared project', (await bob.req('GET', `/api/projects/${pid}`)).status === 200);
    check('member sees it in his list', ((await bob.req('GET', '/api/projects')).data || []).some(r => r.id === pid));
    check('member can reach sub-routes', (await bob.req('GET', `/api/io/project/${pid}/imports`)).status === 200);
    check('owner still has access', (await alice.req('GET', `/api/projects/${pid}`)).status === 200);
    check('membership change is audited', (await sql(`SELECT COUNT(*)::int AS n FROM security_audit_log WHERE action='admin.user.projects'`))[0].n >= 1);
    check('admin revokes bob', (await admin.req('PUT', `/api/admin/users/${bobId}/projects`, { projectIds: [] })).status === 200);
    check('revoked member → 404 again', (await bob.req('GET', `/api/projects/${pid}`)).status === 404);
    check('revoked member list is empty', !((await bob.req('GET', '/api/projects')).data || []).some(r => r.id === pid));

    console.log('\nAudit attribution (signed-in user, not "System")\n');
    const sv = await alice.req('POST', '/api/projects', { name: 'Alice Plant', instances: [{ cm_type: 'XYZ', instance_name: 'INST_AUDIT_1', sampling_time: 1 }] });
    check('alice saves an instance', sv.status === 200, JSON.stringify(sv.data).slice(0, 160));
    const au = await sql(`SELECT DISTINCT changed_by FROM audit_log WHERE project_id=$1 AND entity_type ILIKE '%instance%'`, [pid]);
    check('instance audit row records the signed-in user', au.length > 0 && au.every(r => r.changed_by === 'alice@test.local'), JSON.stringify(au));
    check('no "System" attribution from a signed-in request', !(await sql(`SELECT 1 FROM audit_log WHERE project_id=$1 AND changed_by='System'`, [pid])).length);

    const bobBody = await bob.req('POST', '/api/instance-conflicts/detect', { projectId: pid, instances: [] });
    check('other user → 404 via body projectId', bobBody.status === 404);
    const bobGen = await bob.req('POST', '/api/generate', { projectName: 'Alice Plant', instances: [{}] });
    check('other user → 404 generate by project name', bobGen.status === 404);
    const takeover = await bob.req('POST', '/api/projects', { name: 'Alice Plant' });
    check('other user cannot overwrite via upsert-by-name (409)', takeover.status === 409);
    const bobList = await bob.req('GET', '/api/projects');
    check("user's list contains only own projects", bobList.status === 200 && bobList.data.length === 0);
    check('non-existent id → 404 (same as foreign)', (await bob.req('GET', '/api/projects/999999')).status === 404);
    check('unknown /api route fails closed (403)', (await alice.req('GET', '/api/totally-new-route')).status === 403);
    check('shared catalogue readable by any signed-in user', (await bob.req('GET', '/api/hw-config/signal-types')).status === 200);
    const aliceLatest = await bob.req('GET', '/api/io/imports/latest');
    check('imports/latest does not leak others\' imports', aliceLatest.status === 200 && aliceLatest.data === null);

    console.log('\nAdmin full access + audit + soft delete\n');
    const beforeAudit = Number((await sql(`SELECT COUNT(*) n FROM security_audit_log WHERE action LIKE 'admin.project.%'`))[0].n);
    check('admin opens another user\'s project', (await admin.req('GET', `/api/projects/${pid}`)).status === 200);
    const allList = await admin.req('GET', '/api/projects?all=true');
    check('admin ?all=true lists all with owner', allList.data.some(x => x.id === pid && x.owner_email === 'alice@test.local'));
    check('admin default list = own only', !(await admin.req('GET', '/api/projects')).data.some(x => x.id === pid));
    check('admin edits another user\'s project', (await admin.req('POST', '/api/projects', { name: 'Alice Plant', comment: 'edited by admin' })).status === 200);
    check('ownership unchanged by admin edit', (await sql(`SELECT owner_id FROM projects WHERE id=$1`, [pid]))[0].owner_id === aliceId);
    const audits = await sql(`SELECT action, actor_email, target_id FROM security_audit_log WHERE action LIKE 'admin.project.%' ORDER BY id`);
    check('admin actions on others\' projects audited with actor', audits.length > beforeAudit && audits.every(a => a.actor_email === ADMIN.email));
    check('admin soft-deletes another user\'s project', (await admin.req('DELETE', `/api/projects/${pid}`)).status === 200);
    const row = (await sql(`SELECT deleted_at FROM projects WHERE id=$1`, [pid]))[0];
    check('row kept with deleted_at set (soft delete)', row && row.deleted_at);
    check('hidden from owner after delete', (await alice.req('GET', `/api/projects/${pid}`)).status === 404);
    check('hidden from owner list', !(await alice.req('GET', '/api/projects')).data.some(x => x.id === pid));
    const adminProjects = await admin.req('GET', '/api/admin/projects');
    check('admin still sees deleted project', adminProjects.data.some(x => x.id === pid && x.deleted_at));
    check('user cannot restore', (await alice.req('POST', `/api/admin/projects/${pid}/restore`)).status === 403);
    check('admin restores', (await admin.req('POST', `/api/admin/projects/${pid}/restore`)).status === 200);
    check('owner sees it again', (await alice.req('GET', `/api/projects/${pid}`)).status === 200);
    check('admin reassigns project to bob', (await admin.req('PATCH', `/api/admin/projects/${pid}`, { ownerId: bobId })).status === 200);
    check('bob now has access, alice does not', (await bob.req('GET', `/api/projects/${pid}`)).status === 200 && (await alice.req('GET', `/api/projects/${pid}`)).status === 404);

    console.log('\nAdmin: reset password\n');
    check('reset requires admin\'s own password (wrong → 403)', (await admin.req('POST', `/api/admin/users/${aliceId}/reset-password`, { adminPassword: 'not my password' })).status === 403);
    check('reset rejects missing step-up password', (await admin.req('POST', `/api/admin/users/${aliceId}/reset-password`, {})).status === 400);
    check('admin cannot reset own password here', (await admin.req('POST', `/api/admin/users/${(await sql(`SELECT id FROM users WHERE email=$1`, [ADMIN.email]))[0].id}/reset-password`, { adminPassword: ADMIN.password })).status === 400);
    check('alice session valid before reset', (await alice.req('GET', '/api/auth/me')).status === 200);
    const rs = await admin.req('POST', `/api/admin/users/${aliceId}/reset-password`, { adminPassword: ADMIN.password });
    check('reset returns generated password once', rs.status === 200 && rs.data.generated && rs.data.password.length >= 16);
    check('target\'s existing session dies immediately', (await alice.req('GET', '/api/auth/me')).status === 401);
    check('old password no longer works', (await new Client_().login('alice@test.local', PW + 'A')).status === 401);
    const alice2 = new Client_();
    check('new password works with no old-password check', (await alice2.login('alice@test.local', rs.data.password)).status === 200);
    check('password never in audit log', (await sql(`SELECT 1 FROM security_audit_log WHERE details::text LIKE $1`, [`%${rs.data.password}%`])).length === 0);
    check('reset audited naming admin + target', (await sql(`SELECT 1 FROM security_audit_log WHERE action='admin.password_reset' AND outcome='success' AND actor_email=$1 AND target_id=$2`, [ADMIN.email, aliceId])).length === 1);
    check('response not cacheable', (await admin.req('POST', `/api/admin/users/${bobId}/reset-password`, { adminPassword: ADMIN.password, newPassword: PW + 'B' })).headers.get('cache-control') === 'no-store');

    console.log('\nSelf-service change password\n');
    const cp = new Client_(), cp2 = new Client_();
    await cp.login('alice@test.local', rs.data.password); await cp2.login('alice@test.local', rs.data.password);
    check('wrong current password → 400', (await cp.req('POST', '/api/auth/change-password', { currentPassword: 'wrong', newPassword: PW + 'Z' })).status === 400);
    check('weak new password → 400', (await cp.req('POST', '/api/auth/change-password', { currentPassword: rs.data.password, newPassword: 'ab' })).status === 400);
    check('change succeeds', (await cp.req('POST', '/api/auth/change-password', { currentPassword: rs.data.password, newPassword: PW + 'Z' })).status === 200);
    check('own session survives', (await cp.req('GET', '/api/auth/me')).status === 200);
    check('all other sessions revoked', (await cp2.req('GET', '/api/auth/me')).status === 401);

    console.log('\nLock-out, disable, last admin\n');
    const victim = new Client_();
    for (let i = 0; i < 5; i++) await victim.login('bob@test.local', 'bad password attempt');
    const locked = await victim.login('bob@test.local', PW + 'B');
    check('after 5 failures even the right password is refused (locked)', locked.status === 401);
    check('lock audited', (await sql(`SELECT 1 FROM security_audit_log WHERE action='auth.lock'`)).length >= 1);
    check('admin can unlock', (await admin.req('PATCH', `/api/admin/users/${bobId}`, { unlock: true })).status === 200);
    const bob2 = new Client_();
    check('login works after unlock', (await bob2.login('bob@test.local', PW + 'B')).status === 200);
    check('admin disables user', (await admin.req('PATCH', `/api/admin/users/${bobId}`, { isActive: false })).status === 200);
    check('disabled user\'s live session dies at once', (await bob2.req('GET', '/api/auth/me')).status === 401);
    check('disabled user cannot log in (generic error)', (await new Client_().login('bob@test.local', PW + 'B')).data?.error === 'Invalid email or password.');
    const adminId = (await sql(`SELECT id FROM users WHERE email=$1`, [ADMIN.email]))[0].id;
    check('last admin cannot be disabled', (await admin.req('PATCH', `/api/admin/users/${adminId}`, { isActive: false })).status === 409);
    check('last admin cannot be demoted', (await admin.req('PATCH', `/api/admin/users/${adminId}`, { role: 'user' })).status === 409);

    console.log('\nSessions\n');
    const s = new Client_(); await s.login('alice@test.local', PW + 'Z');
    await sql(`UPDATE sessions SET last_seen_at = NOW() - INTERVAL '31 minutes' WHERE user_id=$1`, [aliceId]);
    check('idle timeout expires session', (await s.req('GET', '/api/auth/me')).status === 401);
    const s2 = new Client_(); await s2.login('alice@test.local', PW + 'Z');
    await sql(`UPDATE sessions SET expires_at = NOW() - INTERVAL '1 minute' WHERE user_id=$1 AND revoked_at IS NULL`, [aliceId]);
    check('absolute timeout expires session', (await s2.req('GET', '/api/auth/me')).status === 401);
    const s3 = new Client_(); await s3.login('alice@test.local', PW + 'Z');
    const oldCookie = s3.cookie;
    check('logout ok', (await s3.req('POST', '/api/auth/logout', {})).status === 200);
    s3.cookie = oldCookie;
    check('revoked session token no longer valid', (await s3.req('GET', '/api/auth/me')).status === 401);
    const s4 = new Client_(); await s4.login('alice@test.local', PW + 'Z'); const c1 = s4.cookie;
    await s4.login('alice@test.local', PW + 'Z');
    check('new token on every login (no fixation)', c1 !== s4.cookie);

    console.log('\nAudit log + headers\n');
    const al = await admin.req('GET', '/api/admin/audit-log?action=auth.login&limit=5');
    check('audit log viewer filters', al.status === 200 && al.data.rows.length > 0 && al.data.rows.every(r => r.action.startsWith('auth.login')));
    check('audit log rejects unknown query params', (await admin.req('GET', '/api/admin/audit-log?x=1')).status === 400);
    const hh = await anon.req('GET', '/api/healthz');
    check('security headers present', hh.headers.get('x-content-type-options') === 'nosniff' && /frame-ancestors 'none'/.test(hh.headers.get('content-security-policy') || ''));
    const errRes = await admin.req('POST', '/api/admin/users', undefined);
    check('malformed/empty body → generic 400, no stack', errRes.status === 400 && !JSON.stringify(errRes.data).includes('node_modules'));
    const bad = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json' });
    check('broken JSON → 400 without stack trace', bad.status === 400 && !(await bad.text()).includes(' at '));
  } finally {
    server.kill();
    await new Promise(r => setTimeout(r, 500));
    await dropDb().catch(() => {});
  }
  process.exit(H.summary());
})().catch(async (e) => { console.error(e); await dropDb().catch(() => {}); process.exit(1); });
