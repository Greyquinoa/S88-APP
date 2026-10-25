// scripts/create-admin.js — one-time bootstrap of the first administrator.
//
//   npm run create-admin                       (prompts for email + password)
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin   (non-interactive, one-time values)
//   npm run create-admin -- --force            (create another admin even if one exists)
//
// The logic lives in src/cli/createAdmin.js so the packaged exe can run it too.
'use strict';
const { createAdmin } = require('../src/cli/createAdmin');

createAdmin().then((code) => process.exit(code))
  .catch((e) => { console.error('create-admin failed:', e.message); process.exit(1); });
