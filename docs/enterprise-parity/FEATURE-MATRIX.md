# Enterprise-parity feature matrix (scope: Instances grid only)

Status legend: Planned / Not feasible / (later) Done. Effort S/M/L. Risk L/M/H.

## Discovery findings
- Stack: React 18 + Vite 5 (frontend/vite.config.mjs), TypeScript 6 (tsc available), Express 4 + `pg` (backend), PostgreSQL 18 local (`s88_app`).
- AG Grid: `ag-grid-community` / `ag-grid-react` 35.3.1, registered via `ModuleRegistry.registerModules([AllCommunityModule])` in `frontend/src/InstancesGrid.tsx`. Row model: client-side. No enterprise packages present.
- Instances grid: `InstancesGrid.tsx` (773 lines), fed by `tabInstances` in `App.jsx` (React state, filtered per CM/EM/EPH tab). ~56 rows in the current project.
- Persistence: instances are saved as part of a whole-project save (`routes/projects.js`: DELETE + re-INSERT into `project_instances`). Inline edits live in client state until saved.
- Derived columns (Status, Connections, Hierarchy, Blocks) are computed client-side from reconciliation data, folders and library; they are NOT columns in `project_instances`.
- Auth: `requireAuth`, `csrfCheck`, `accessGuard` with per-route regex RULES (`auth/access.js`). A new `/api/grid/*` route needs a RULES entry or it is denied/unscoped.
- DB: no migration framework (schema is `CREATE TABLE IF NOT EXISTS` in `db.js`). Extensions available: ltree, pg_trgm, tablefunc. `exceljs` already a backend dependency (MIT).
- Tooling gaps: no ESLint, no frontend test runner, no Playwright. Backend tests are plain `node src/tests/*.test.js` scripts. "Lint" gate = `tsc --noEmit` + `vite build`.

## Key architectural decision (needs your call)
The reference plan says Infinite Row Model + `POST /api/grid/query`. For Instances that conflicts with how the app works: the grid shows unsaved client state plus client-derived columns, and the data is small (tens to low thousands). A server row model would show stale data and lose derived columns / inline editing.
Chosen approach unless you object: **dual-mode**.
- Client-side row model stays the default for Instances (keeps all existing behaviour). Features 6-15, 17-19 are built client-side as reusable components/utilities.
- `POST /api/grid/query` + SQL builder is built and tested against `project_instances` (saved columns only, allowlisted) and exposed behind a "Server mode" toggle in the grid, used for the 1M-row requirement, grouping/pivot SQL and Excel streaming. Derived columns are unavailable in server mode (documented).

## Matrix
| # | Feature | Community-native? | Plan (no Enterprise) | Effort | Risk | Status |
|---|---|---|---|---|---|---|
| 1 | Server-side sort/filter/paging | No (Infinite RM is Community; SSRM is Enterprise) | `POST /api/grid/query`, zod-validated, column allowlist, parameterised SQL, Infinite Row Model datasource, statement_timeout, rate limit | L | M | Done, not browser-verified (Server view toggle, read-only) |
| 2 | Row grouping + aggregation | No | Client mode: custom grouping via `isFullWidthRow`/group renderer over flat rows. Server mode: `GROUP BY`/`GROUPING SETS`, lazy expand | L | H | Planned |
| 3 | Pivoting | No | Server only: conditional aggregation `FILTER (WHERE ...)`, capped pivot columns (e.g. 50) | L | H | Planned |
| 4 | Tree data | Partly (Enterprise in AG Grid) | Recursive CTE on hierarchy path (PC/TR/Unit/CM); custom tree cell renderer | M | M | Planned |
| 5 | Master/detail | No | Full-width detail rows (`isFullWidthRow`) with nested Community grid (e.g. connections/blocks) | M | M | Planned |
| 6 | Set filter | No | Custom filter component; distinct values from `GET /api/grid/distinct` (server mode) or loaded rows (client mode) | M | L | Implemented, not browser-verified |
| 7 | Multi filter | No | Custom filter composing text/set/number | M | M | Planned |
| 8 | Advanced filter builder | No | Nested AND/OR UI -> filter model -> client predicate and SQL translation | L | M | Server side done (builder); UI pending |
| 9 | Cell range selection + status summary | No | Custom pointer/keyboard range overlay, custom status panel (count/sum/avg/min/max) | L | H | Implemented, not browser-verified |
| 10 | Clipboard + fill handle | Partial (copy row/cell native) | TSV copy/paste via Clipboard API with validation + undo stack; fill handle for editable cells | L | H | Implemented (no fill handle; Ctrl+D), not browser-verified |
| 11 | Side bar (columns + filters panel) | No (Community has no tool panel) | Custom side panel using column API; drag-to-group zones | L | M | Planned |
| 12 | Context menu / column menu | No | Custom lightweight menus (copy, export, pin, group by, autosize) | M | L | Planned |
| 13 | Row/column pinning, totals row | Yes | `pinnedTopRowData`/`pinnedBottomRowData`, column `pinned` | S | L | Planned |
| 14 | Status bar | No | Custom bottom bar (counts, selection aggregates, loading) | S | L | Planned |
| 15 | Rich select / date editor | Partial | Custom searchable select + date editors with ARIA | M | L | Planned |
| 16 | Excel export | No (CSV is Community) | `exceljs` (MIT, already installed), server-streamed for large sets; grouping outline | M | M | Planned |
| 17 | Integrated charts | No | ECharts (Apache-2.0) from range/grouped data; new dependency | L | M | Planned |
| 18 | Sparklines | No | Tiny SVG cell renderer, no library. Instances has little numeric series data, so limited use | S | L | Planned (low value here) |
| 19 | Find, conditional formatting, persisted grid state | Partial (quick filter, column state API) | Find with highlight + next/prev; rule-based `cellClassRules`; `grid_state` table (reversible migration), save/restore/reset per user | M | M | Planned |

### Not feasible / limited
- True Server-Side Row Model parity (Enterprise-only API): replaced by Infinite Row Model + custom grouping; no server-side group-level lazy aggregation inside the grid's own model.
- Pivot mode with pivoted-column groups in client mode: server mode only.
- Integrated chart toolbar/range-chart UX: simplified chart dialog.
- Derived columns (Status, Connections, Hierarchy) in server mode: need persisted/derived SQL; unavailable until modelled.

### Migration plan
No migration framework exists. I will add `backend/migrations/enterprise-parity/NNN_name.up.sql/.down.sql` with a small runner script (`npm run migrate:parity -- up|down`), first needed for `grid_state` and indexes (`pg_trgm`, `(project_id, instance_name)`).

### Test plan
Backend: node-script tests (existing style) for the SQL builder incl. injection attempts, plus integration tests per endpoint. Frontend: no runner exists; adding Playwright (Apache-2.0) as a dev dependency for smoke tests, recorded in DEPENDENCIES.md.
