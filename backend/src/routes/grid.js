// src/routes/grid.js — server-side data endpoint for the grid "server mode".
//
// POST /api/grid/project/:projectId/:dataset/query
//
// The project id lives in the path (not the body) so the central accessGuard
// can authorise it. Only datasets/columns in services/gridQuery/datasets.js
// are reachable.
'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { getDb } = require('../db');
const { runGridQuery, runGridDistinct } = require('../services/gridQuery/run');
const { GridQueryError } = require('../services/gridQuery/builder');

const router = express.Router();

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.GRID_RATE_LIMIT) || 240,
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `grid:${req.user?.id || 'anon'}`,
  validate: { keyGeneratorIpFallback: false },
  handler: (_req, res) => res.status(429).json({ error: 'Too many grid requests. Slow down.', code: 'rate_limited' }),
});

const colId = z.string().min(1).max(64);
const QuerySchema = z.object({
  startRow: z.number().int().min(0).optional(),
  endRow: z.number().int().min(1).optional(),
  sortModel: z.array(z.object({ colId, sort: z.enum(['asc', 'desc']) }).strict()).max(5).optional(),
  filterModel: z.record(colId, z.unknown()).optional(),
  advancedFilter: z.unknown().optional(),
  quickFilter: z.string().max(500).optional(),
  countTotal: z.boolean().optional(),
}).strict();

router.post('/project/:projectId/:dataset/query', limiter, async (req, res) => {
  const projectId = Number(req.params.projectId);
  if (!Number.isInteger(projectId) || projectId <= 0) return res.status(400).json({ error: 'Invalid project' });

  const parsed = QuerySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request', details: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) });
  }
  try {
    res.json(await runGridQuery(getDb(), req.params.dataset, projectId, parsed.data));
  } catch (e) {
    if (e instanceof GridQueryError) return res.status(e.status).json({ error: e.message });
    if (e.code === '57014') return res.status(504).json({ error: 'Query timed out. Narrow the filter.', code: 'timeout' });
    console.error('[Grid] query failed:', e.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

const DistinctSchema = z.object({
  col: colId,
  search: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
}).strict();

// GET /api/grid/project/:projectId/:dataset/distinct?col=cmType&search=va&limit=200
router.get('/project/:projectId/:dataset/distinct', limiter, async (req, res) => {
  const projectId = Number(req.params.projectId);
  if (!Number.isInteger(projectId) || projectId <= 0) return res.status(400).json({ error: 'Invalid project' });
  const parsed = DistinctSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
  try {
    const { col, search, limit } = parsed.data;
    res.json(await runGridDistinct(getDb(), req.params.dataset, projectId, col, search, limit));
  } catch (e) {
    if (e instanceof GridQueryError) return res.status(e.status).json({ error: e.message });
    if (e.code === '57014') return res.status(504).json({ error: 'Query timed out.', code: 'timeout' });
    console.error('[Grid] distinct failed:', e.message);
    res.status(500).json({ error: 'Query failed' });
  }
});

module.exports = router;
