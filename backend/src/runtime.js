// src/runtime.js — single source of truth for where config, assets and the
// built frontend live, in dev (plain node) and when packaged as a Node SEA exe.
// Requiring this module loads the .env file (once).
'use strict';
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

let isSea = false;
try { isSea = require('node:sea').isSea(); } catch { /* Node without node:sea */ }

const devRoot = path.join(__dirname, '..');                 // backend/
const appRoot = isSea ? path.dirname(process.execPath) : devRoot;

function defaultConfigPath() {
  if (process.env.S88X_CONFIG) return process.env.S88X_CONFIG;
  if (isSea) return path.join(process.env.ProgramData || 'C:\\ProgramData', 'S88x', 'config', '.env');
  return path.join(devRoot, '.env');
}
const configPath = defaultConfigPath();
require('dotenv').config({ path: configPath });

// Bundled read-only assets (SIMIT template, optional breached-password list).
const assetsDir = isSea ? path.join(appRoot, 'assets') : path.join(devRoot, 'src', 'assets');
const assetPath = (...p) => path.join(assetsDir, ...p);
const dataAssetPath = (...p) => (isSea ? path.join(appRoot, 'assets', ...p) : path.join(devRoot, 'data', ...p));

// Built SPA: FRONTEND_DIST wins, then <appRoot>/../frontend/dist (installed layout
// and repo layout are the same shape), else null (API-only, e.g. dev with Vite).
function frontendDist() {
  const candidates = [
    process.env.FRONTEND_DIST,
    path.join(appRoot, '..', 'frontend', 'dist'),
  ].filter(Boolean);
  return candidates.find((d) => fs.existsSync(path.join(d, 'index.html'))) || null;
}

// A SEA's own require() only resolves builtins, so native addons that cannot be
// bundled (argon2) are loaded from <appRoot>/node_modules. In dev: plain require.
function requireNative(name) {
  if (!isSea) return require(name);
  return createRequire(path.join(appRoot, 'node_modules', 'noop.js'))(name);
}

module.exports = { isSea, appRoot, configPath, assetPath, dataAssetPath, frontendDist, requireNative };
