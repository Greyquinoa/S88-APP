'use strict';

// Shared harness for the auth/security integration tests.
// Uses an ISOLATED throwaway database cloned from the dev DB (never the dev DB itself).
// ensureSchema() can't bootstrap an empty DB (pre-existing ordering issue), hence the clone.

const path = require('path');
const { spawn, spawnSync } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });
const { Client } = require('pg');

const BACKEND = path.join(__dirname, '..', '..', '..');
const SOURCE_DB = process.env.PGDATABASE || 's88_app';

function makeHarness({ db, port }) {
  const base = `http://localhost:${port}`;
  const env = { ...process.env, PGDATABASE: db, PORT: String(port), NODE_ENV: 'test' };
  delete env.AUTH_PEPPER;
  let passed = 0, failed = 0;

  const conn = (database) => new Client({
    host: env.PGHOST || 'localhost', port: Number(env.PGPORT) || 5432,
    user: env.PGUSER || 'postgres', password: env.PGPASSWORD || '', database,
  });

  const h = {
    db, base, env, backend: BACKEND,

    check(label, cond, extra = '') {
      if (cond) { passed++; console.log(`  ✓ ${label}`); }
      else { failed++; console.log(`  ✗ ${label} ${extra}`); }
    },
    summary() { console.log(`\n${passed} passed, ${failed} failed\n`); return failed ? 1 : 0; },

    async setupDb() {
      const c = conn('postgres'); await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      await c.query(`CREATE DATABASE ${db} TEMPLATE ${SOURCE_DB}`);
      await c.end();
      // The dev DB may already hold real accounts; tests need a blank identity slate.
      const t = conn(db); await t.connect();
      try {
        await t.query(`UPDATE projects SET owner_id = NULL, deleted_by = NULL`);
        for (const tb of ['io_imports', 'hw_imports', 'eph_em_imports', 'sfc_imports']) {
          await t.query(`UPDATE ${tb} SET created_by_user_id = NULL`).catch(() => {});
        }
        await t.query(`DELETE FROM security_audit_log`).catch(() => {});
        await t.query(`DELETE FROM project_members`).catch(() => {});
        await t.query(`DELETE FROM sessions`).catch(() => {});
        await t.query(`DELETE FROM users`);
      } finally { await t.end(); }
    },
    async dropDb() {
      const c = conn('postgres'); await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); await c.end();
    },
    async sql(q, p) {
      const c = conn(db); await c.connect();
      try { return (await c.query(q, p)).rows; } finally { await c.end(); }
    },

    createAdmin(email, password, extraEnv = {}) {
      return spawnSync('node', ['scripts/create-admin.js'], {
        cwd: BACKEND, env: { ...env, ...extraEnv, ADMIN_EMAIL: email, ADMIN_PASSWORD: password }, encoding: 'utf8',
      });
    },

    async startServer(extraEnv = {}) {
      const server = spawn('node', ['src/server.js'], { cwd: BACKEND, env: { ...env, ...extraEnv }, stdio: process.env.TEST_SERVER_LOG ? 'inherit' : 'ignore' });
      for (let i = 0; i < 120; i++) {
        try { if ((await fetch(`${base}/api/healthz`)).ok) return server; } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 500));
      }
      server.kill();
      throw new Error('server did not start');
    },

    // Minimal cookie-jar client
    Client: class {
      constructor() { this.cookie = ''; this.csrf = ''; }
      async req(method, url, body, headers = {}) {
        const hd = { ...headers };
        if (body !== undefined && !(body instanceof FormData)) hd['Content-Type'] = 'application/json';
        if (this.cookie) hd.Cookie = this.cookie;
        if (this.csrf && !('x-csrf-token' in hd)) hd['X-CSRF-Token'] = this.csrf;
        const payload = body === undefined ? undefined : (body instanceof FormData ? body : JSON.stringify(body));
        const res = await fetch(base + url, { method, headers: hd, body: payload, redirect: 'manual' });
        const sc = res.headers.getSetCookie?.() || [];
        for (const c of sc) {
          const [pair] = c.split(';');
          if (/=;?$/.test(pair) || /expires=Thu, 01 Jan 1970/i.test(c)) this.cookie = ''; else this.cookie = pair;
        }
        let data = null; const t = await res.text(); try { data = JSON.parse(t); } catch { data = t; }
        return { status: res.status, data, headers: res.headers, setCookie: sc };
      }
      async login(email, password) {
        const r = await this.req('POST', '/api/auth/login', { email, password });
        if (r.status === 200) this.csrf = r.data.csrfToken;
        return r;
      }
    },
  };
  return h;
}

module.exports = { makeHarness };
