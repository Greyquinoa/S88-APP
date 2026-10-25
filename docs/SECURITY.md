# Authentication, roles and operations

Implements `s88x-auth-plan.md`. Local accounts only (login ID + password; the ID may be an email or a plain username such as `admin`), roles `admin` and `user`.

## How it works
- **Sessions:** opaque 256-bit token in an HttpOnly, SameSite=Lax cookie (`__Host-` prefix and `Secure` in production). Only the SHA-256 of the token is stored (`sessions`). Idle timeout 30 min, absolute 12 h (env-configurable). Logout, password change/reset and disabling a user revoke sessions server-side.
- **Passwords:** argon2id (+ optional `AUTH_PEPPER`), min 3 (`PASSWORD_MIN_LENGTH`, raise it for production) / max 128 chars, no complexity rules, blocked only if in the breached list (`backend/data/breached-passwords.txt` and/or HIBP with `HIBP_ENABLED=true`).
- **Login:** generic error for every failure, hash comparison always performed, 5 failures → 15 min lock (admin can unlock), per-IP and per-email rate limits, every attempt audited.
- **CSRF:** synchronizer token (per session, returned by `/api/auth/login` and `/api/auth/me`, sent as `X-CSRF-Token`) plus an Origin check. The frontend sends both automatically via `frontend/src/auth/authFetch.js`.
- **Authorization:** `backend/src/auth/access.js`. Every `/api` request must match an access rule that resolves it to a project (or marks it shared reference data). **A route with no rule is refused (403)** — add a rule when you add a route. Users get 404 for other people's projects; admins have full access, and their actions on projects they do not own are audited (`admin.project.*`).
- **Project access:** a project has one owner (its creator) plus any number of members. The admin ticks the projects a user may use under **Administration → Users → Projects** (`project_members`); users see and open only owned + member projects, everything else is 404. Changes are audited (`admin.user.projects`).
- **Projects:** `projects.owner_id`; delete is a soft delete (`deleted_at`), admin can restore; `npm run purge-deleted-projects` hard-deletes after `PROJECT_PURGE_DAYS`.
- **Audit:** `security_audit_log` (monthly partitions; the older `audit_log` table is the unrelated project change history). `npm run audit-retention` drops partitions older than `AUDIT_RETENTION_MONTHS`.

## First-time setup
1. Start the backend once (creates the new tables/columns — additive only).
2. `npm run create-admin` in `backend/` (prompts; refuses if an admin exists unless `--force`). Existing projects are assigned to this admin.
3. Set `AUTH_PEPPER` (required when `NODE_ENV=production`).
4. Sign in, create users under **Administration → Users**, reassign projects under **All projects**.

## Deployment requirements
- **Same origin:** serve the frontend and `/api` under one host via a reverse proxy (cookies are SameSite=Lax; a separately hosted frontend such as Vercel will not receive the session cookie).
- **HTTPS** with the company's internal CA, HSTS at the proxy, firewall to the office subnet only. Set `TRUST_PROXY` to the number of proxy hops.
- Frontend CSP (set at the proxy/static host, since the API's own CSP is `default-src 'none'`): `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'`.
- DB roles: see `backend/scripts/db-roles.sql`. Schedule `audit-retention` and `purge-deleted-projects` daily/monthly under the maintenance role. Keep NTP time sync and tested encrypted backups.

## Tests (run from `backend/`; each clones the dev DB into a throwaway database and drops it afterwards)
- `npm run test:auth` — login, timing-equivalence, lock-out, sessions, CSRF/Origin, admin access + audit + soft delete, password reset, last-admin protection.
- `npm run test:security` — XXE, entity expansion ("billion laughs"), external DTD, deep nesting against all three XML parsers and over HTTP; oversize upload (413), non-spreadsheet upload, unauthenticated/no-CSRF upload, upload rate limit.
- `npm run test:authz-matrix` — enumerates **every** route from `src/routes/*.js` + the mounts in `server.js` and checks: each has an access rule; the set of routes open to any signed-in user equals the reviewed list in the test (`EXPECTED_OPEN`) and the admin-only deletes equal `EXPECTED_ADMIN_ONLY`; other user → 404 on every project-scoped route (in-process and over HTTP); no session → 401 on every route; regular user → 403 on every admin route; soft-deleted project hidden from its owner but reachable by admin. **Adding a route that is open to all users fails this test until you add it to `EXPECTED_OPEN` on purpose.**

XML safety: `src/auth/xmlSafety.js` rejects any DOCTYPE/ENTITY and excessive nesting before the importers parse. (xml2js/sax does not resolve external entities anyway; the guard makes that independent of the library.)

## Shared catalogue policy
The hardware catalogue/templates (`/api/hw-config/module-templates`, `slot-compat`, `station-auto-slots`, `hardware-resolution`, `catalogue/*`, `slot-default-subslots`, `/api/module-parameters`, `/api/valve-commands`) are shared by all projects. Any signed-in user may **view and create/edit**; **DELETE is administrator-only** (403 for everyone else, audited as `authz.denied`). The rule is method-based in `src/auth/access.js` (`sharedData`), so a delete route added under those prefixes later is admin-only automatically. Note: a few edit endpoints replace a row's children (e.g. `PUT slot-default-subslots`, `PUT valve-commands`) — that is treated as an edit, not a delete.

## Known gaps (not yet done)
- No optimistic-concurrency `version` yet (the app has no revision table to attach it to).
- Dependency: `npm audit` still reports 2 moderate findings (`uuid` via `exceljs`); the fix is a breaking downgrade of `exceljs`. No CI pipeline, Semgrep or ZAP scan is configured in this repo yet.
- Structured logging (`pino`) is not adopted; request IDs are attached and error responses are generic, but logs are still `console.*`.
- The ASVS L2 self-review has not been done.
