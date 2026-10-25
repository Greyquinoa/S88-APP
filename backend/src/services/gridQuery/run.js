// src/services/gridQuery/run.js — execute a built grid query with a hard
// statement timeout. Kept separate from the route so tests can call it directly.
'use strict';
const { DATASETS } = require('./datasets');
const { buildQuery, GridQueryError } = require('./builder');

const TIMEOUT_MS = Number(process.env.GRID_QUERY_TIMEOUT_MS) || 8000;

function dataset(name) {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(DATASETS, name)) {
    throw Object.assign(new GridQueryError('Unknown dataset'), { status: 404 });
  }
  return DATASETS[name];
}

/**
 * @returns {{rows: object[], lastRow: number|null, totalCount?: number}}
 *   lastRow is the total row count once the end of data has been reached, else null.
 */
async function runGridQuery(db, datasetName, projectId, body) {
  const ds = dataset(datasetName);
  const q = buildQuery(ds, projectId, body);

  const out = await db.transaction(async () => {
    // Literal number from env/default, never client input. SET LOCAL is scoped
    // to this transaction so the pooled connection is not left changed.
    await db.prepare(`SET LOCAL statement_timeout = ${Math.trunc(TIMEOUT_MS)}`).run();
    // Pass params as ONE array: db.js flattens one level, which would
    // otherwise flatten the array-valued params used by set filters.
    const rows = await db.prepare(q.sql).all(q.params);
    const total = body?.countTotal ? (await db.prepare(q.countSql).get(q.countParams))?.n : undefined;
    return { rows, total };
  })();

  const hasMore = out.rows.length > q.pageSize;
  const result = {
    rows: out.rows.slice(0, q.pageSize),
    lastRow: hasMore ? null : q.startRow + out.rows.length,
  };
  if (out.total !== undefined) result.totalCount = out.total;
  return result;
}

module.exports = { runGridQuery, TIMEOUT_MS };
