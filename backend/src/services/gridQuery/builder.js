// src/services/gridQuery/builder.js — translate an AG Grid-style request into
// parameterised SQL. Pure (no DB access) so it can be unit tested, including
// injection attempts. Rules:
//   * identifiers come only from the dataset allowlist
//   * every client value is a bound parameter ($n)
//   * anything unrecognised is rejected with GridQueryError (HTTP 400)
'use strict';

class GridQueryError extends Error {
  constructor(message) { super(message); this.name = 'GridQueryError'; this.status = 400; }
}
const bad = (m) => { throw new GridQueryError(m); };

const LIMITS = {
  maxPageSize: 1000,
  maxStartRow: 10_000_000,
  maxSort: 5,
  maxSetValues: 1000,
  maxConditions: 100,
  maxDepth: 5,
  maxQuickWords: 5,
  maxTextLength: 500,
  maxDistinct: 500,
};

const escLike = (s) => s.replace(/[\\%_]/g, (m) => '\\' + m);
const LIKE_ESCAPE = " ESCAPE '\\'";

/** Collects bound parameters and hands out $n placeholders. */
function makeParams() {
  const values = [];
  return { values, add(v) { values.push(v); return `$${values.length}`; } };
}

function column(ds, colId) {
  if (typeof colId !== 'string' || !Object.prototype.hasOwnProperty.call(ds.columns, colId)) {
    bad(`Unknown column: ${typeof colId === 'string' ? colId.slice(0, 40) : typeof colId}`);
  }
  return ds.columns[colId];
}

function str(v, what) {
  if (typeof v !== 'string' && typeof v !== 'number') bad(`${what} must be a string`);
  const s = String(v);
  if (s.length > LIMITS.maxTextLength) bad(`${what} too long`);
  return s;
}
function num(v, what) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) bad(`${what} must be a finite number`);
  return n;
}
function iso(v, what) {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) bad(`${what} must be an ISO date`);
  return v;
}

// ── Leaf conditions ──────────────────────────────────────────────────────────
function textCond(expr, c, P) {
  const type = c.type;
  if (type === 'blank') return `(${expr} IS NULL OR ${expr} = '')`;
  if (type === 'notBlank') return `(${expr} IS NOT NULL AND ${expr} <> '')`;
  const v = str(c.filter ?? '', 'filter');
  switch (type) {
    case 'contains':    return `${expr} ILIKE ${P.add(`%${escLike(v)}%`)}${LIKE_ESCAPE}`;
    case 'notContains': return `(${expr} IS NULL OR ${expr} NOT ILIKE ${P.add(`%${escLike(v)}%`)}${LIKE_ESCAPE})`;
    case 'startsWith':  return `${expr} ILIKE ${P.add(`${escLike(v)}%`)}${LIKE_ESCAPE}`;
    case 'endsWith':    return `${expr} ILIKE ${P.add(`%${escLike(v)}`)}${LIKE_ESCAPE}`;
    case 'equals':      return `lower(${expr}) = lower(${P.add(v)})`;
    case 'notEqual':    return `(${expr} IS NULL OR lower(${expr}) <> lower(${P.add(v)}))`;
    default: return bad(`Unsupported text operator: ${String(type).slice(0, 30)}`);
  }
}

function numberCond(expr, c, P) {
  const type = c.type;
  if (type === 'blank') return `${expr} IS NULL`;
  if (type === 'notBlank') return `${expr} IS NOT NULL`;
  if (type === 'inRange') {
    return `(${expr} >= ${P.add(num(c.filter, 'filter'))} AND ${expr} <= ${P.add(num(c.filterTo, 'filterTo'))})`;
  }
  if (type === 'notEqual') return `(${expr} IS NULL OR ${expr} <> ${P.add(num(c.filter, 'filter'))})`;
  const ops = { equals: '=', lessThan: '<', lessThanOrEqual: '<=', greaterThan: '>', greaterThanOrEqual: '>=' };
  if (!Object.prototype.hasOwnProperty.call(ops, type)) bad(`Unsupported number operator: ${String(type).slice(0, 30)}`);
  return `${expr} ${ops[type]} ${P.add(num(c.filter, 'filter'))}`;
}

function dateCond(expr, c, P) {
  const type = c.type;
  if (type === 'blank') return `${expr} IS NULL`;
  if (type === 'notBlank') return `${expr} IS NOT NULL`;
  if (type === 'inRange') {
    return `(${expr} >= ${P.add(iso(c.filter, 'filter'))}::timestamptz AND ${expr} <= ${P.add(iso(c.filterTo, 'filterTo'))}::timestamptz)`;
  }
  const f = P.add(iso(c.filter, 'filter'));
  switch (type) {
    case 'equals':      return `${expr}::date = ${f}::date`;
    case 'notEqual':    return `(${expr} IS NULL OR ${expr}::date <> ${f}::date)`;
    case 'lessThan':    return `${expr} < ${f}::timestamptz`;
    case 'greaterThan': return `${expr} > ${f}::timestamptz`;
    default: return bad(`Unsupported date operator: ${String(type).slice(0, 30)}`);
  }
}

function booleanCond(expr, c, P) {
  if (c.type === 'blank') return `${expr} IS NULL`;
  if (typeof c.filter !== 'boolean') bad('boolean filter must be true or false');
  return `${expr} = ${P.add(c.filter)}`;
}

function setCond(col, c, P) {
  if (!Array.isArray(c.values)) bad('set filter needs a values array');
  if (c.values.length > LIMITS.maxSetValues) bad('set filter has too many values');
  const hasNull = c.values.some((v) => v === null);
  const vals = c.values.filter((v) => v !== null);
  let any = null;
  if (vals.length) {
    if (col.type === 'number') {
      any = `${col.expr} = ANY(${P.add(vals.map((v) => num(v, 'value')))}::numeric[])`;
    } else if (col.type === 'boolean') {
      if (vals.some((v) => typeof v !== 'boolean')) bad('boolean set values must be booleans');
      any = `${col.expr} = ANY(${P.add(vals)}::boolean[])`;
    } else if (col.type === 'date') {
      bad('set filter is not supported on date columns');
    } else {
      any = `${col.expr} = ANY(${P.add(vals.map((v) => str(v, 'value')))}::text[])`;
    }
  }
  const nul = hasNull
    ? (col.type === 'text' ? `(${col.expr} IS NULL OR ${col.expr} = '')` : `${col.expr} IS NULL`)
    : null;
  const parts = [any, nul].filter(Boolean);
  return parts.length ? `(${parts.join(' OR ')})` : 'FALSE';
}

/** One condition on one column. `used` collects joins that must be present. */
function condition(ds, colId, c, P, used) {
  if (c === null || typeof c !== 'object') bad('Invalid filter');
  const col = column(ds, colId);
  if (col.join) used.add(col.join);
  const ft = c.filterType;
  if (ft !== col.type && ft !== 'set') bad(`Filter type '${String(ft).slice(0, 20)}' does not match column '${colId}'`);

  if (Array.isArray(c.conditions)) {                     // AG Grid combined filter
    if (c.conditions.length < 1 || c.conditions.length > 4) bad('Invalid number of conditions');
    const op = c.operator === 'OR' ? 'OR' : c.operator === 'AND' ? 'AND' : bad('operator must be AND or OR');
    const parts = c.conditions.map((x) => condition(ds, colId, { ...x, filterType: x?.filterType ?? ft }, P, used));
    return `(${parts.join(` ${op} `)})`;
  }
  if (ft === 'set') return setCond(col, c, P);
  if (col.type === 'text') return textCond(col.expr, c, P);
  if (col.type === 'number') return numberCond(col.expr, c, P);
  if (col.type === 'date') return dateCond(col.expr, c, P);
  return booleanCond(col.expr, c, P);
}

/** Nested AND/OR tree from the advanced filter builder. */
function advancedNode(ds, node, P, used, depth, counter) {
  if (depth > LIMITS.maxDepth) bad('Advanced filter nested too deeply');
  if (++counter.n > LIMITS.maxConditions) bad('Advanced filter has too many conditions');
  if (node === null || typeof node !== 'object') bad('Invalid advanced filter node');
  if (Array.isArray(node.conditions) && node.colId === undefined) {
    const logic = node.logic === 'OR' ? 'OR' : node.logic === 'AND' ? 'AND' : bad('logic must be AND or OR');
    if (node.conditions.length === 0) return 'TRUE';
    return `(${node.conditions.map((n) => advancedNode(ds, n, P, used, depth + 1, counter)).join(` ${logic} `)})`;
  }
  return condition(ds, node.colId, node, P, used);
}

function quickFilter(ds, text, P, used) {
  const words = String(text).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  if (words.length > LIMITS.maxQuickWords) bad('Too many search words');
  const cols = Object.values(ds.columns).filter((c) => c.quick);
  return words.map((w) => {
    const ph = P.add(`%${escLike(w.slice(0, 100))}%`);
    const ors = cols.map((c) => {
      if (c.join) used.add(c.join);
      return `${c.expr} ILIKE ${ph}${LIKE_ESCAPE}`;
    });
    return `(${ors.join(' OR ')})`;
  }).join(' AND ');
}

/**
 * @param {object} ds        dataset from datasets.js
 * @param {number} projectId
 * @param {object} req       validated request body
 * @returns {{sql, params, countSql, countParams, startRow, pageSize}}
 */
function buildQuery(ds, projectId, req = {}) {
  if (!Number.isInteger(projectId) || projectId <= 0) bad('Invalid project');
  const startRow = req.startRow ?? 0;
  const endRow = req.endRow ?? startRow + 100;
  if (!Number.isInteger(startRow) || startRow < 0 || startRow > LIMITS.maxStartRow) bad('Invalid startRow');
  if (!Number.isInteger(endRow) || endRow <= startRow) bad('Invalid endRow');
  const pageSize = endRow - startRow;
  if (pageSize > LIMITS.maxPageSize) bad(`Page size limited to ${LIMITS.maxPageSize} rows`);

  const P = makeParams();
  const used = new Set();
  const where = [`${ds.projectColumn} = ${P.add(projectId)}`];

  const fm = req.filterModel ?? {};
  if (fm === null || typeof fm !== 'object' || Array.isArray(fm)) bad('filterModel must be an object');
  for (const [colId, c] of Object.entries(fm)) where.push(condition(ds, colId, c, P, used));
  if (req.advancedFilter) where.push(advancedNode(ds, req.advancedFilter, P, used, 0, { n: 0 }));
  if (req.quickFilter) {
    const q = quickFilter(ds, req.quickFilter, P, used);
    if (q) where.push(q);
  }

  const whereSql = where.join(' AND ');
  const countParams = [...P.values];
  const countJoins = [...used].map((k) => ds.joins[k]).join(' ');
  const countSql = `SELECT count(*)::int AS n FROM ${ds.from} ${countJoins} WHERE ${whereSql}`;

  // ORDER BY: columns validated against the allowlist, direction from a literal.
  const sortModel = req.sortModel?.length ? req.sortModel : ds.defaultSort;
  if (sortModel.length > LIMITS.maxSort) bad('Too many sort columns');
  const order = sortModel.map((s) => {
    const col = column(ds, s?.colId);
    if (col.join) used.add(col.join);
    if (s.sort !== 'asc' && s.sort !== 'desc') bad('sort must be asc or desc');
    // NOT NULL columns skip NULLS LAST so a backward index scan can serve DESC.
    return `${col.expr} ${s.sort === 'desc' ? 'DESC' : 'ASC'}${col.notNull ? '' : ' NULLS LAST'}`;
  });
  // Deterministic paging. The tiebreaker follows the first sort's direction so
  // (col, id) indexes can be scanned backwards for DESC.
  if (column(ds, sortModel[0].colId).expr !== ds.tiebreaker) {
    order.push(`${ds.tiebreaker} ${sortModel[0].sort === 'desc' ? 'DESC' : 'ASC'}`);
  }

  const select = Object.entries(ds.columns)
    .map(([key, c]) => { if (c.join) used.add(c.join); return `${c.expr} AS "${key}"`; })
    .join(', ');
  const joins = [...used].map((k) => ds.joins[k]).join(' ');
  // limit + 1 lets the caller detect the end of data without a COUNT.
  const limitPh = P.add(pageSize + 1);
  const offsetPh = P.add(startRow);
  const sql = `SELECT ${select} FROM ${ds.from} ${joins} WHERE ${whereSql} ORDER BY ${order.join(', ')} LIMIT ${limitPh} OFFSET ${offsetPh}`;

  return { sql, params: P.values, countSql, countParams, startRow, pageSize };
}

/**
 * Distinct values of one column (set-filter list). Optional case-insensitive
 * search. Fetches limit+1 so the caller can tell if the list was truncated.
 * @returns {{sql, params, limit}}
 */
function buildDistinct(ds, projectId, colId, search, limit) {
  if (!Number.isInteger(projectId) || projectId <= 0) bad('Invalid project');
  const col = column(ds, colId);
  const lim = limit === undefined ? 200 : limit;
  if (!Number.isInteger(lim) || lim < 1 || lim > LIMITS.maxDistinct) bad(`limit must be 1-${LIMITS.maxDistinct}`);
  const P = makeParams();
  const where = [`${ds.projectColumn} = ${P.add(projectId)}`];
  if (search !== undefined && search !== '') {
    const text = str(search, 'search');
    where.push(`${col.expr}::text ILIKE ${P.add(`%${escLike(text)}%`)}${LIKE_ESCAPE}`);
  }
  const join = col.join ? ds.joins[col.join] : '';
  const sql = `SELECT ${col.expr} AS v, count(*)::int AS n FROM ${ds.from} ${join} WHERE ${where.join(' AND ')} `
    + `GROUP BY ${col.expr} ORDER BY ${col.expr} ASC NULLS FIRST LIMIT ${P.add(lim + 1)}`;
  return { sql, params: P.values, limit: lim, type: col.type };
}

module.exports = { buildQuery, buildDistinct, GridQueryError, LIMITS };
