// src/main.js — entry point for the esbuild bundle / Node SEA executable.
// (Dev still uses `node src/server.js`; require.main checks don't survive bundling.)
//
//   s88x-backend.exe                 start the server
//   s88x-backend.exe --create-admin  bootstrap the first administrator (see cli/createAdmin.js)
//   s88x-backend.exe --version
'use strict';
const runtime = require('./runtime');
const pkg = require('../package.json');

const args = process.argv.slice(2);

if (args.includes('--version')) {
  console.log(pkg.version);
  process.exit(0);
} else if (args.includes('--create-admin')) {
  require('./cli/createAdmin').createAdmin(args)
    .then((code) => process.exit(code))
    .catch((e) => { console.error('create-admin failed:', e.message); process.exit(1); });
} else {
  console.log(`[Server] S88x backend ${pkg.version} — config: ${runtime.configPath}`);
  require('./server').start();
}
