// src/server.js — Express entry point
'use strict';
const path = require('path');
const fs   = require('fs');
const runtime = require('./runtime'); // loads the .env; must stay before any config-reading require

const express = require('express');
const cors    = require('cors');
const helmet  = require('helmet');
const cookieParser = require('cookie-parser');
const crypto  = require('crypto');
const { initDb, ensureSchema, recordAppVersion } = require('./db');
const { config, assertConfig } = require('./auth/config');
const { ensureAuthSchema, ensureAuditPartitions } = require('./auth/schema');
const { attachSession, requireAuth, requireAdmin, originCheck, csrfCheck } = require('./auth/middleware');
const { accessGuard } = require('./auth/access');
const { bindRequestUser } = require('./auth/requestContext');
const { uploadLimiter } = require('./auth/middleware');
const authRoutes  = require('./routes/auth');
const adminRoutes = require('./routes/admin');

const libraryRoutes        = require('./routes/library');
const generateRoutes       = require('./routes/generate');
const projectRoutes        = require('./routes/projects');
const unitTypeRoutes       = require('./routes/unitTypes');
const ioRoutes             = require('./routes/io');
const ephEmImportRoutes    = require('./routes/ephEmImport');
const compositeCmRoutes    = require('./routes/compositeCmTypes');
const valveCommandRoutes   = require('./routes/valveCommands');
const hwConfigRoutes       = require('./routes/hwConfig');
const hwControllersRoutes  = require('./routes/hwControllers');
const hwFieldbusesRoutes   = require('./routes/hwFieldbuses');
const mrpConfigRoutes      = require('./routes/mrpConfig');
const signalMappingRoutes  = require('./routes/signalMappings');
const ioConnectionRoutes   = require('./routes/ioConnections');
const connectionRoutes     = require('./routes/connections');
const moduleParametersRoutes = require('./routes/moduleParameters');
const workflowRoutes       = require('./routes/workflow');
const instanceConflictRoutes = require('./routes/instanceConflicts');
const ioConflictRoutes       = require('./routes/ioConflicts');
const reconciliationRoutes = require('./routes/reconciliation');
const simitExportRoutes    = require('./routes/simitExport');
const sfcImportRoutes      = require('./routes/sfcImport');
const gridRoutes           = require('./routes/grid');

const app  = express();
const PORT = process.env.PORT || 3001;
// Dev keeps listening on all interfaces as before; the installer's .env sets HOST explicitly.
const HOST = process.env.HOST || '0.0.0.0';

// Behind a reverse proxy set TRUST_PROXY (e.g. "1") so rate limiting and the
// audit log see real client IPs. Never enable it when the API is directly exposed.
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
app.disable('x-powered-by');

// Security headers. The API serves JSON only, so its CSP is maximally strict.
// Static SPA responses get their own CSP (below), so this one is scoped to /api.
const helmetBase = {
  referrerPolicy: { policy: 'no-referrer' },
  hsts: config.tlsEnabled || (config.isProd && config.cookieSecure) ? { maxAge: 31536000, includeSubDomains: true } : false,
};
const apiHelmet = helmet({
  ...helmetBase,
  contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
});
const spaHelmet = helmet({
  ...helmetBase,
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"],
    scriptSrc:  ["'self'"],
    styleSrc:   ["'self'", "'unsafe-inline'"],
    imgSrc:     ["'self'", 'data:', 'blob:'],
    fontSrc:    ["'self'", 'data:'],
    connectSrc: ["'self'"],
    frameAncestors: ["'none'"],
    // helmet's default upgrade-insecure-requests would break plain-HTTP LAN use
    upgradeInsecureRequests: null,
  } },
});
app.use('/api', apiHelmet);

// Same-origin deployment is the supported model (frontend + API behind one host,
// or the Vite proxy in dev), so CORS is only an explicit allow-list — never '*'.
app.use(cors({ origin: config.allowedOrigins, credentials: true }));
app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  res.set('X-Request-Id', req.id);
  next();
});
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));
app.use('/api', originCheck, attachSession);

// ── Public + auth endpoints (the ONLY routes reachable without a session) ─────
app.get('/api/health',  (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.get('/api/healthz', (_req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);

// ── Everything below requires a session (deny by default) ─────────────────────
app.use('/api', requireAuth, csrfCheck, uploadLimiter, bindRequestUser);
app.use('/api/admin', requireAdmin, adminRoutes);
// Object-level authorization for every remaining route; unknown routes fail closed.
app.use('/api', accessGuard);

// Library / CM-types / Composite CM types are project-scoped — mounted nested
// under /api/projects/:projectId/... so every route in these routers sees
// req.params.projectId. (Kept as separate app.use() calls, matching how
// projectRoutes itself is mounted, rather than nesting inside projectRoutes.)
app.use('/api/projects/:projectId/library',            libraryRoutes);
app.use('/api/projects/:projectId/cm-types',            libraryRoutes);
app.use('/api/projects/:projectId/composite-cm-types',  compositeCmRoutes);
app.use('/api/generate',  generateRoutes);
app.use('/api/projects',  projectRoutes);
app.use('/api/unit-types',        unitTypeRoutes);
app.use('/api/io',                ioRoutes);
app.use('/api/eph-em',            ephEmImportRoutes);
app.use('/api/valve-commands',   valveCommandRoutes);
app.use('/api/hw-config',        hwConfigRoutes);
app.use('/api/hw-controllers',   hwControllersRoutes);
app.use('/api/hw-fieldbuses',    hwFieldbusesRoutes);
app.use('/api/mrp',              mrpConfigRoutes);
app.use('/api/signal-mappings',  signalMappingRoutes);
app.use('/api/io-connections',   ioConnectionRoutes);
app.use('/api/connections',      connectionRoutes);
app.use('/api/module-parameters', moduleParametersRoutes);
app.use('/api/workflow',         workflowRoutes);
app.use('/api/instance-conflicts', instanceConflictRoutes);
app.use('/api/io-conflicts',       ioConflictRoutes);
app.use('/api/reconciliation',   reconciliationRoutes);
app.use('/api/simit-export',     simitExportRoutes);
app.use('/api/sfc-import',       sfcImportRoutes);
app.use('/api/grid',             gridRoutes);

// Unknown /api paths get JSON, never the SPA shell.
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// ── Documentation (VitePress docs served from /docs) ────────────────────────
const docsDir = path.join(__dirname, '../../docs/.vitepress/dist');
if (fs.existsSync(docsDir)) {
  app.use('/docs', express.static(docsDir, { index: 'index.html', maxAge: '1h',
    setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
  // SPA fallback for VitePress (handles routes like /docs/guide/projects)
  app.get('/docs/*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(docsDir, 'index.html'));
  });
}

// ── Built frontend (installed mode; in dev Vite serves it and proxies /api) ───
const distDir = runtime.frontendDist();
if (distDir) {
  app.use(spaHelmet);
  app.use(express.static(distDir, { index: false, maxAge: '1h',
    setHeaders: (res, file) => { if (file.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Generic errors to clients; details go to the log only.
app.use((err, req, res, _next) => {
  console.error(`[Error] ${req.method} ${req.originalUrl} (req ${req.id}):`, err.stack || err);
  if (res.headersSent) return;
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON body' });
  if (err.type === 'entity.too.large')   return res.status(413).json({ error: 'Request body too large' });
  // multer: oversize files → 413, any other malformed multipart → 400 (never a stack trace)
  if (err.name === 'MulterError') {
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Uploaded file too large' : 'Invalid upload' });
  }
  if (err.name === 'UnsafeXmlError') return res.status(400).json({ error: err.message });
  res.status(500).json({ error: 'Internal server error', requestId: req.id });
});

async function start() {
  try {
    assertConfig();
    console.log('[Server] Starting backend server...');
    console.log(`[Server] Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`[Server] Database host: ${process.env.PGHOST || 'localhost'}`);

    console.log('[Server] Initializing database...');
    await initDb();
    console.log('[Server] Database initialized');

    console.log('[Server] Ensuring schema...');
    await ensureSchema();
    console.log('[Server] Schema ready');
    await ensureAuthSchema();
    console.log('[Server] Auth schema ready');
    await recordAppVersion(require('../package.json').version);
    // Keep next months' audit partitions created (needs CREATE rights; otherwise
    // the maintenance role does it — rows fall back to the default partition).
    setInterval(() => ensureAuditPartitions().catch(e => console.warn('[Audit] partition maintenance:', e.message)),
      24 * 3600 * 1000).unref();

    const onListen = () => {
      const scheme = config.tlsEnabled ? 'https' : 'http';
      console.log(`[Server] PCS7 Generator backend → ${scheme}://${HOST}:${PORT}${distDir ? ` (serving ${distDir})` : ' (API only)'}`);
    };
    const server = config.tlsEnabled
      ? require('https').createServer({
          cert: fs.readFileSync(process.env.TLS_CERT_FILE),
          key:  fs.readFileSync(process.env.TLS_KEY_FILE),
        }, app).listen(PORT, HOST, onListen)
      : app.listen(PORT, HOST, onListen);

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[Server] Port ${PORT} is already in use — is another instance still running?`);
      } else {
        console.error('[Server] Server error:', err.message);
      }
      process.exit(1);
    });

    // Release the port cleanly on Ctrl+C / nodemon restart / kill
    const shutdown = (signal) => {
      console.log(`\n[Server] ${signal} received — shutting down…`);
      server.close(() => {
        console.log('[Server] Closed. Port released.');
        process.exit(0);
      });
      // Force-exit if close() hangs on lingering connections
      setTimeout(() => {
        console.error('[Server] Forced shutdown after timeout.');
        process.exit(1);
      }, 5000).unref();
    };

    process.on('SIGINT',  () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (err) {
    console.error('[Server] Failed to start:', err.message);
    process.exit(1);
  }
}

// Only listen when run directly; tests can require('./server').app.
if (require.main === module) start();
module.exports = { app, start };
