# Enterprise-parity features (Instances grid)

## Cell range selection  (matrix #9)  — implemented, NOT yet browser-verified
Code: `frontend/src/gridParity/` (`rangeModel.ts`, `useRangeClipboard.ts`, `RangeStatusBar.tsx`), wired into `InstancesGrid.tsx`.
- Click-drag or Shift+click selects a rectangle; Shift+Arrows extend; Ctrl+A selects all; Esc / plain arrows collapse to one cell.
- Outline + tint drawn with a CSS `::after` overlay, so duplicate/missing-value cell highlights stay visible.
- Status bar shows cells selected, count, sum, avg, min, max (numeric cells only; skipped above 50,000 cells).
- Sorting or filtering clears the range (row indexes change).
- Keyboard accessible; the status bar is an `aria-live` region. Individual cells do not get `aria-selected`.
- Limits vs AG Grid Enterprise: one range only (no Ctrl+click multi-range), no autoscroll while dragging past the edge, no fill handle (Ctrl+D fill down instead).

## Clipboard  (matrix #10)  — implemented, NOT yet browser-verified
- Ctrl+C copies the range as TSV using the displayed text (labels, not ids), so it pastes cleanly into Excel.
- Ctrl+V parses TSV (quoted cells, CRLF). Pastes from the selection's top-left; a single value fills the whole selection.
- Validation per cell: read-only cells skipped; Type / Controller / Hierarchy accept a label or id and reject unknown text; Sample MS must be numeric. The status bar reports changed / read-only / invalid counts.
- Ctrl+X cuts (clears only cells that accept an empty value). Ctrl+D fills the top row down.
- Ctrl+Z (or the Undo button) reverts the last 50 paste/cut/fill operations. Edits go through `setDataValue`, so the existing `onRowUpdate` save path is used.
- Uses the browser `copy`/`cut`/`paste` events, so no clipboard permission prompt.
- Limits: undo is per grid instance and lost on reload; no redo.

## Server-side query endpoint  (matrix #1, #8 server side)  — backend done, grid "server mode" toggle NOT built yet
`POST /api/grid/project/:projectId/instances/query` (project id is in the path so the existing access guard applies).
Body (all optional, unknown keys rejected): `startRow, endRow, sortModel, filterModel, advancedFilter, quickFilter, countTotal`.
Response: `{ rows, lastRow, totalCount? }`. `lastRow` is null until the end of data is reached (fetches pageSize+1 rows instead of running COUNT); `totalCount` only when `countTotal: true`.
- Filters: AG Grid shapes. Text (contains/notContains/equals/notEqual/startsWith/endsWith/blank/notBlank), number (incl. inRange), date, boolean, set (values array, null = blanks), combined `{operator, conditions}`. `advancedFilter` is a nested AND/OR tree (depth 5, 100 conditions).
- Safety: column ids are resolved through `services/gridQuery/datasets.js`; values are bound parameters; LIKE wildcards in user text are escaped; page size max 1000; 8 s statement timeout (`GRID_QUERY_TIMEOUT_MS`); 240 requests/min/user (`GRID_RATE_LIMIT`); zod body validation.
- Columns available: the stored ones plus controller and folder names. Derived grid columns (Status badge, Connections, Hierarchy path) are not in the database, so they cannot be filtered/sorted server-side.
- Deviation from the original brief: path is project-scoped instead of a bare `/api/grid/query`.
- Migration `001_instances_query_indexes` (pg_trgm, name/type/sample-ms indexes). NOT yet applied to the dev database; run `npm run migrate:parity -- up` in `backend/`.
- Limits: OFFSET paging gets slower deep into the data (about 0.4 s at row 500,000 of 1M); a rare quick-filter term scans all rows because it ORs across joined columns (about 0.7 s at 1M).

### Measured at 1,000,000 instances in one project (local PostgreSQL 18, page size 100, median of 5 runs, ms)
| Request | before indexes | after 001 |
|---|---|---|
| first page | 2.1 | 1.8 |
| first page + total count | 144 | 130 |
| deep page, offset 500,000 | 704 | 387 |
| sort name desc | 1479 | 1.3 |
| sort type, name | 581 | 154 |
| name contains (rare) | 478 | 2.5 |
| name starts with | 233 | 23 |
| set filter on type + count | 151 | 128 |
| number filter + sort | 404 | 197 |
| quick filter, common word | 3.5 | 2.3 |
| quick filter, rare word | 780 | 735 |
| advanced OR/AND tree | 921 | 763 |
Reproduce on a throwaway database only: `PGDATABASE=<name containing test/perf/tpl/scratch> npm run perf:grid -- 1000000 --explain` (the script refuses other names).

Tests: `npm run test:grid-query` (63 unit checks incl. injection attempts), `npm run test:grid-integration` (39 checks over HTTP with real login). The integration test and `test:authz-matrix` clone the dev database, which fails while the app is connected; stop the app first, or restore a dump into a scratch database and point `PGDATABASE` at it.

## Set filter  (matrix #6)  — implemented, NOT yet browser-verified
Code: `frontend/src/gridParity/SetFilter.tsx` (custom AG Grid Community filter component).
- Checkbox list with search, "Select all" (tri-state; with a search it means "select all results"), value counts and a "(Blanks)" entry.
- Client mode collects values from the loaded rows. Server mode calls `GET /api/grid/project/:id/instances/distinct?col=&search=&limit=` (allowlisted column, max 500 values, search escaped and bound, same rate limit and timeout).
- Produces `{filterType: "set", values: [...]}`, which the server's SQL builder turns into `= ANY($n)` (null = blanks).
- Applied today to the Status column (it previously used `agSetColumnFilter`, an Enterprise filter that does nothing in Community) and to Type, Controller, Hierarchy, Status and Source in Server view. Status now also has a real value, so it sorts too.
- Limits: when a column has more than 500 distinct values only the first 500 are listed; changing the selection then limits the filter to the listed values (the filter shows a note). Client mode does not narrow the list by other active filters. Set filter on date columns is not supported.

## Server view  (matrix #1 UI)  — implemented, NOT yet browser-verified
A "Server view" toggle in the Instances toolbar (shown when a project is saved) switches the grid to AG Grid's Infinite Row Model fed by `POST /api/grid/.../query`.
- Sorting, filtering (text / number / set), quick search and paging run in PostgreSQL; the grid keeps about 30 blocks of 100 rows in memory.
- Read-only on purpose: it shows saved rows, so inline edit, delete, bulk actions, CSV export and the role pane are hidden. Unsaved edits and the derived Connections / Blocks columns are not shown. Refresh button re-queries.
- Range selection and clipboard copy work on loaded rows; paste is skipped because the cells are not editable.
- Excel export of the full result is a later item.

## Tests
- Unit (pure logic): `npm run test:unit` in `frontend/` — 6 passing.
- Browser smoke: `npm run test:e2e` with `npx vite --port 5199` running; harness at `/e2e/harness.html`. Could not run on the author's machine (browser automation blocked by admin policy).
