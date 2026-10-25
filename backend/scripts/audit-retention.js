// scripts/audit-retention.js — maintenance job (run under the MAINTENANCE/migration DB role).
// Creates upcoming monthly partitions of security_audit_log and drops whole partitions
// older than AUDIT_RETENTION_MONTHS (default 12). The app role cannot DELETE audit rows;
// dropping a partition is the only way rows ever leave the table.
//
//   npm run audit-retention            (apply)
//   npm run audit-retention -- --dry   (show what would be dropped)
'use strict';
const { initDb, getDb } = require('../src/db');
const { ensureAuditPartitions } = require('../src/auth/schema');
const { config } = require('../src/auth/config');

(async () => {
  await initDb();
  const db = getDb();
  const dry = process.argv.includes('--dry');
  if (!dry) await ensureAuditPartitions(3);

  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - config.auditRetentionMonths, 1));
  const parts = await db.prepare(`
    SELECT c.relname AS name FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
    WHERE p.relname = 'security_audit_log'
  `).all();

  let dropped = 0;
  for (const { name } of parts) {
    const m = name.match(/^security_audit_log_y(\d{4})m(\d{2})$/);
    if (!m) continue;                       // never touch the default partition
    const start = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
    if (start < cutoff) {
      console.log(`${dry ? '[dry] would drop' : 'dropping'} ${name}`);
      if (!dry) await db.prepare(`DROP TABLE ${name}`).run();   // name validated by regex above
      dropped++;
    }
  }
  console.log(`Retention ${config.auditRetentionMonths} months: ${dropped} partition(s) ${dry ? 'eligible' : 'dropped'}.`);
  process.exit(0);
})().catch((e) => { console.error('audit-retention failed:', e.message); process.exit(1); });
