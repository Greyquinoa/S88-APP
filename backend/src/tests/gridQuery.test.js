'use strict';
// Unit tests for the grid SQL builder (no database needed), including
// injection attempts.   Run: node src/tests/gridQuery.test.js

const { buildQuery, buildDistinct, GridQueryError, LIMITS } = require('../services/gridQuery/builder');
const { DATASETS } = require('../services/gridQuery/datasets');

const ds = DATASETS.instances;
let passed = 0, failed = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
};
const rejects = (label, req, projectId = 1) => {
  try { buildQuery(ds, projectId, req); check(label, 'accepted', 'rejected'); }
  catch (e) { check(label, e instanceof GridQueryError, true); }
};

// ── basics ───────────────────────────────────────────────────────────────────
{
  const q = buildQuery(ds, 7, {});
  check('defaults: project param first', q.params[0], 7);
  check('defaults: limit is pageSize+1, offset 0', q.params.slice(-2), [101, 0]);
  check('defaults: ordered by id once (no duplicate tiebreaker)', /ORDER BY pi\.id ASC LIMIT/.test(q.sql), true);
  check('no question marks (db.js would rewrite them)', q.sql.includes('?') || q.countSql.includes('?'), false);
  check('count query skips unused joins', q.countSql.includes('LEFT JOIN'), false);
  check('main query selects joined display columns', q.sql.includes('LEFT JOIN hw_controllers c'), true);
}
{
  const q = buildQuery(ds, 1, { startRow: 200, endRow: 300 });
  check('paging params', q.params.slice(-2), [101, 200]);
}

// ── sorting ──────────────────────────────────────────────────────────────────
{
  const q = buildQuery(ds, 1, { sortModel: [{ colId: 'instanceName', sort: 'desc' }, { colId: 'samplingTime', sort: 'asc' }] });
  check('multi-sort: NOT NULL col has no NULLS clause, nullable does', q.sql.includes('ORDER BY pi.instance_name DESC, (CASE WHEN pi.sampling_time'), true);
  check('multi-sort: nullable col NULLS LAST, tiebreaker follows first sort', /ASC NULLS LAST, pi\.id DESC LIMIT/.test(q.sql), true);
}

// ── filters ──────────────────────────────────────────────────────────────────
{
  const q = buildQuery(ds, 1, { filterModel: { instanceName: { filterType: 'text', type: 'contains', filter: '50%_off\\' } } });
  check('LIKE wildcards in user text are escaped', q.params[1], '%50\\%\\_off\\\\%');
  check('contains uses ILIKE with ESCAPE', q.sql.includes("pi.instance_name ILIKE $2 ESCAPE '\\'"), true);
}
{
  const q = buildQuery(ds, 1, { filterModel: { samplingTime: { filterType: 'number', type: 'inRange', filter: 100, filterTo: '2000' } } });
  check('number inRange binds both ends as numbers', q.params.slice(1, 3), [100, 2000]);
}
{
  const q = buildQuery(ds, 1, { filterModel: { cmType: { filterType: 'set', values: ['A', 'B', null] } } });
  check('set filter binds an array + blank clause', q.params[1], ['A', 'B']);
  check('set filter SQL', q.sql.includes("pi.cm_type = ANY($2::text[]) OR (pi.cm_type IS NULL OR pi.cm_type = '')"), true);
}
{
  const q = buildQuery(ds, 1, { filterModel: { cmType: { filterType: 'set', values: [] } } });
  check('empty set filter selects nothing', q.sql.includes('AND FALSE'), true);
}
{
  const q = buildQuery(ds, 1, { filterModel: { instanceName: { filterType: 'text', operator: 'OR', conditions: [
    { type: 'startsWith', filter: 'U101' }, { type: 'endsWith', filter: '_X' }] } } });
  check('combined text filter ORs two conditions', /\(pi\.instance_name ILIKE \$2 ESCAPE '\\' OR pi\.instance_name ILIKE \$3/.test(q.sql), true);
}
{
  const q = buildQuery(ds, 1, { filterModel: { isImported: { filterType: 'boolean', filter: true } } });
  check('boolean filter', q.params[1], true);
}
{
  const q = buildQuery(ds, 1, { filterModel: { controllerName: { filterType: 'text', type: 'equals', filter: 'AS01' } } });
  check('filter on joined column adds join to count query', q.countSql.includes('LEFT JOIN hw_controllers c'), true);
}
{
  const q = buildQuery(ds, 1, { quickFilter: 'AS01 valve' });
  check('quick filter: one param per word, AND of ORs', [q.params[1], q.params[2]], ['%AS01%', '%valve%']);
  check('quick filter pulls in joins for count', q.countSql.includes('LEFT JOIN project_hierarchy_folders f'), true);
}
{
  const q = buildQuery(ds, 1, { advancedFilter: { logic: 'OR', conditions: [
    { colId: 'cmType', filterType: 'text', type: 'equals', filter: 'CM_VALVE' },
    { logic: 'AND', conditions: [
      { colId: 'samplingTime', filterType: 'number', type: 'greaterThan', filter: 500 },
      { colId: 'isGenerated', filterType: 'boolean', filter: false } ] } ] } });
  check('advanced filter nests AND inside OR', /\(lower\(pi\.cm_type\) = lower\(\$2\) OR \(\(CASE WHEN pi\.sampling_time .* > \$3 AND pi\.is_generated = \$4\)\)/.test(q.sql), true);
}

// ── injection & validation ───────────────────────────────────────────────────
{
  const payload = "'; DROP TABLE project_instances; --";
  const q = buildQuery(ds, 1, {
    filterModel: { instanceName: { filterType: 'text', type: 'contains', filter: payload } },
    quickFilter: payload.slice(0, 40).replace(/\s+/g, ''),
  });
  check('payload value never appears in SQL text', q.sql.includes('DROP'), false);
  check('payload value is a bound parameter', q.params.some((p) => String(p).includes('DROP TABLE')), true);
}
rejects('unknown column in filterModel', { filterModel: { nope: { filterType: 'text', type: 'contains', filter: 'x' } } });
rejects('SQL in filterModel column id', { filterModel: { 'instanceName; DROP TABLE x': { filterType: 'text', type: 'contains', filter: 'x' } } });
rejects('quoted column id', { filterModel: { '"instanceName" OR 1=1 --': { filterType: 'text', type: 'contains', filter: 'x' } } });
rejects('__proto__ column id', { sortModel: [{ colId: '__proto__', sort: 'asc' }] });
rejects('constructor column id', { sortModel: [{ colId: 'constructor', sort: 'asc' }] });
rejects('toString column id', { filterModel: { toString: { filterType: 'text', type: 'contains', filter: 'x' } } });
rejects('sort colId SQL', { sortModel: [{ colId: 'id; DROP TABLE x', sort: 'asc' }] });
rejects('sort direction injection', { sortModel: [{ colId: 'id', sort: 'asc; DROP TABLE x' }] });
rejects('operator injection', { filterModel: { instanceName: { filterType: 'text', type: 'contains) OR (1=1', filter: 'x' } } });
rejects('number operator injection', { filterModel: { samplingTime: { filterType: 'number', type: "equals' OR '1'='1", filter: 1 } } });
rejects('number value must be numeric', { filterModel: { samplingTime: { filterType: 'number', type: 'equals', filter: '1; DROP TABLE x' } } });
rejects('NaN number', { filterModel: { samplingTime: { filterType: 'number', type: 'equals', filter: 'NaN' } } });
rejects('date must be ISO', { filterModel: { acceptedAt: { filterType: 'date', type: 'equals', filter: "now(); DROP TABLE x" } } });
rejects('filterType mismatch (text filter on number column)', { filterModel: { samplingTime: { filterType: 'text', type: 'contains', filter: 'x' } } });
rejects('combined operator must be AND/OR', { filterModel: { instanceName: { filterType: 'text', operator: '1=1', conditions: [{ type: 'equals', filter: 'a' }] } } });
rejects('too many combined conditions', { filterModel: { instanceName: { filterType: 'text', operator: 'AND', conditions: Array(5).fill({ type: 'equals', filter: 'a' }) } } });
rejects('advanced logic must be AND/OR', { advancedFilter: { logic: 'XOR', conditions: [] } });
{
  let node = { colId: 'cmType', filterType: 'text', type: 'equals', filter: 'a' };
  for (let i = 0; i <= LIMITS.maxDepth + 1; i++) node = { logic: 'AND', conditions: [node] };
  rejects('advanced filter depth cap', { advancedFilter: node });
}
rejects('advanced filter size cap', { advancedFilter: { logic: 'AND', conditions: Array(LIMITS.maxConditions + 1).fill({ colId: 'cmType', filterType: 'text', type: 'equals', filter: 'a' }) } });
rejects('set filter size cap', { filterModel: { cmType: { filterType: 'set', values: Array(LIMITS.maxSetValues + 1).fill('a') } } });
rejects('set values must be strings for text', { filterModel: { cmType: { filterType: 'set', values: [{ a: 1 }] } } });
rejects('page size cap', { startRow: 0, endRow: LIMITS.maxPageSize + 1 });
rejects('endRow <= startRow', { startRow: 50, endRow: 50 });
rejects('negative startRow', { startRow: -1, endRow: 10 });
rejects('fractional startRow', { startRow: 1.5, endRow: 10 });
rejects('too many sort columns', { sortModel: Array(LIMITS.maxSort + 1).fill({ colId: 'id', sort: 'asc' }) });
rejects('too many quick-filter words', { quickFilter: 'a b c d e f' });
rejects('filterModel as array', { filterModel: [] });
rejects('invalid project id', {}, 0);
rejects('non-integer project id', {}, 1.5);

// ── distinct (set-filter values) ─────────────────────────────────────────────
{
  const d = buildDistinct(ds, 4, 'cmType', 'va_l%', 50);
  check('distinct: grouped, ordered, limit+1', /GROUP BY pi\.cm_type ORDER BY pi\.cm_type ASC NULLS FIRST LIMIT \$3$/.test(d.sql) && d.params[2] === 51, true);
  check('distinct: search escaped and bound', d.params[1], '%va\\_l\\%%');
  check('distinct: joined column adds its join', buildDistinct(ds, 4, 'controllerName').sql.includes('LEFT JOIN hw_controllers c'), true);
  check('distinct: default limit 200', buildDistinct(ds, 4, 'cmType').limit, 200);
  const outcome = (fn) => { try { fn(); return 'accepted'; } catch (e) { return e instanceof GridQueryError ? 'rejected' : 'crashed'; } };
  check('distinct: unknown column rejected', outcome(() => buildDistinct(ds, 1, 'x; DROP TABLE y')), 'rejected');
  check('distinct: __proto__ rejected', outcome(() => buildDistinct(ds, 1, '__proto__')), 'rejected');
  check('distinct: limit cap', outcome(() => buildDistinct(ds, 1, 'cmType', '', LIMITS.maxDistinct + 1)), 'rejected');
  check('distinct: bad project', outcome(() => buildDistinct(ds, -1, 'cmType')), 'rejected');
  const q = buildDistinct(ds, 1, 'cmType', "'; DROP TABLE project_instances; --");
  check('distinct: payload only in params', !q.sql.includes('DROP') && q.params.some((p) => String(p).includes('DROP')), true);
}

// Property: no accepted request may put client text into the SQL string.
{
  const evil = ["x'--", 'x" OR 1=1', 'x); SELECT pg_sleep(9);--', '\\', '%', '_'];
  let leaked = false;
  for (const e of evil) {
    const q = buildQuery(ds, 1, { quickFilter: e.slice(0, 40), filterModel: { instanceName: { filterType: 'text', type: 'equals', filter: e } } });
    if (q.sql.includes(e) && e.length > 1) leaked = true;
  }
  check('fuzz: hostile values never reach the SQL string', leaked, false);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
