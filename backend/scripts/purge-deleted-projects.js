// scripts/purge-deleted-projects.js — permanently removes projects soft-deleted more than
// PROJECT_PURGE_DAYS (default 30) ago. Run daily from a scheduler. Each purge is audited.
//
//   npm run purge-deleted-projects            (apply)
//   npm run purge-deleted-projects -- --dry
'use strict';
const { initDb, getDb } = require('../src/db');
const { hardDeleteProject } = require('../src/routes/projects');
const { config } = require('../src/auth/config');
const { audit } = require('../src/auth/audit');

(async () => {
  await initDb();
  const db = getDb();
  const dry = process.argv.includes('--dry');
  const rows = await db.prepare(`
    SELECT id, name, owner_id FROM projects
    WHERE deleted_at IS NOT NULL AND deleted_at < NOW() - (? * INTERVAL '1 day')
  `).all(config.projectPurgeDays);

  for (const p of rows) {
    console.log(`${dry ? '[dry] would purge' : 'purging'} project ${p.id} "${p.name}"`);
    if (dry) continue;
    await hardDeleteProject(p.id);
    await audit(null, { action: 'project.purge', targetType: 'project', targetId: p.id,
                        details: { name: p.name, owner_id: p.owner_id, via: 'purge job' } });
  }
  console.log(`${rows.length} project(s) ${dry ? 'eligible' : 'purged'}.`);
  process.exit(0);
})().catch((e) => { console.error('purge failed:', e.message); process.exit(1); });
