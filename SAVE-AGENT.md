# Save Agent release

Prepared in `C:\Users\HP\.codex\worktrees\save-agent-release\release`, based on fetched `origin/main` commit `41e73a819186917cdc380369ca372ae14e2e0cda` (Editing Sent compatibility). No commit, push, deployment or production database access was performed.

## Behavior and architecture

- `SAVE_AGENT` uses existing employee authentication and `/save-agent`. The existing main admin role is `OWNER` (`ADMIN` is its legacy alias). Only this main admin can create, edit, deactivate, delete or restore Save Agent accounts. CO_ADMIN cannot create, convert accounts to, manage or restore Save Agent accounts. Existing management of other roles is preserved.
- Server authentication confines Save Agents to `/api/auth` and `/api/save-agent`; other roles cannot access Save Agent operations. Frontend protected routes and navigation match this restriction. Existing salary, attendance, commission and production behavior is unchanged.
- Eligibility joins the current `orders.status_id` to `order_statuses`: normalized name must be exactly `save`. The repository's status migrations contain `save` / `Save` and a distinct `Save Done`; IDs are database-assigned, not hardcoded. Deleted and archived orders are excluded. An inactive lookup row does not conceal orders already using that status. No status data is renamed or migrated.
- The queue uses the existing single-flight Calling Agent polling helper, unchanged: five seconds after each request completes, pause/abort when hidden, immediate refresh when visible, cancel during bill operations. Search is debounced 300 ms, trimmed, case-insensitive for text, and parameterized. Literal partial order number/numeric ID, customer name, customer phone and recipient phone searches run in the database.
- Queue ordering uses the latest matching status-transition timestamp, falling back to order creation time when history is unavailable, then order ID. There is no invented transition timestamp. New eligible transitions enter automatically; ineligible orders disappear. Page/filter changes clear selection; polling keeps selection only for orders still on the current page. Summary cards count all active Save orders; pagination totals reflect search and bill filters.
- `GET /api/save-agent/orders`: queue, summary, paginated totals and preview mapping. `GET /api/save-agent/orders/:id/bill`: saved snapshot for a currently eligible order. `POST /api/save-agent/bills`: one or multiple positive order IDs (maximum 50; duplicates removed), with per-order results. UI pages contain 25 orders.
- Existing Orders page **Print Special Bill** courier HTML, barcode, logo, COD mapping and all five dimensions (A4, A5, A6, 80 mm, 4 x 6) are extracted into `courierBill.js`. The admin calls the same extracted function. A parity test compares all five generated documents against the pre-extraction template from the base commit. No replacement invoice, courier booking, courier API or tracking-number generation is introduced. Bulk uses that same document body with page breaks.
- First generation locks the order, checks current eligibility, inserts one immutable version-1 snapshot and an existing `order_activity` audit entry in a transaction. A unique order constraint and order lock serialize concurrent requests. Retries and reprints reuse the original snapshot, generation time and agent. No order/customer/status/assignment/commission/progress/calling fields are written. Each bulk order has an independent transaction; individual failures do not roll back successes.
- Previewing a pending bill does not generate it. The print popup is opened from the click before asynchronous generation to avoid popup blocking. Successful generation records a snapshot, NOT proof of physical printing. Failed or cancelled print dialogs can be retried via reprint without a new generation record.

## Migration and deployment (not executed in production)

`database/save-agent-migration.sql` is additive and rerunnable. It inserts `SAVE_AGENT` if missing and creates `save_agent_bills` with unique order ID, generation actor/time, template version and JSON snapshot. It does not alter/backfill existing orders, calling records, status rows or the existing `order_bills` table. It requires the existing `roles`, `employees`, and `orders` tables; the application additionally uses the already-deployed order contact/archive/status-history fields and existing audit table. It adds no Fardar dependency or Calling Agent migration dependency.

After approval only:

1. Review the exact release diff, back up the target schema/data and confirm the existing main migrations are installed. Test the additive SQL on a staging copy first.
2. Apply `database/save-agent-migration.sql` to the explicitly selected target database using the established migration procedure. Do not enable Save Agent accounts before this schema exists. No production migration command was run as part of implementation.
3. Deploy the matching backend and frontend build together using the existing process. No new environment variables, secrets, packages or paid service are required.
4. Main admin creates a Save Agent through Employees. Verify login redirect, Save queue, preview, single/bulk print, reprint and role denial on staging before production use. Allow browser popups and choose the corresponding printer paper size.
5. Rollback can restore prior application code and deactivate Save Agent accounts. Retain the additive table and historical records rather than dropping data.

## Validation

- 65 frontend/backend unit, rendering, handler and regression checks passed; no skips. Includes five-size legacy template parity, bulk page breaks, escaping, popup behavior, current-page selection, duplicate click prevention, roles, input validation, existing Calling Agent polling and draft preservation, designer reporting and production statuses.
- 46 integration test entries passed (including the five suite parent entries), no skips, on a fresh disposable MySQL 9.2 instance bound only to `127.0.0.1:53318`. Covers Save Agent migration rerun, login/management and API permissions, persisted Save eligibility, deletion/archive guards, phone/text search, pagination/counts, concurrent generation, audit rollback, bulk partial failure, re-entry/reprinting, and preserved existing calling notes/state/history. Also covers Calling Agent release/Editing Sent compatibility, shared corrections and performance reporting. Save-specific integration tests were rerun successfully after the final ordering and preservation assertions.
- Backend `npm run build --prefix server` and explicit syntax checks for both new backend modules passed.
- Frontend production bundle passed via Vite's programmatic API with the unchanged `vite.config.js`. Standard `npm run build --prefix client` encounters this machine's esbuild config-loader directory permission error. Equivalent successful command from `client`: `node --input-type=module -e "const {build}=await import('vite'); const {default:config}=await import('./vite.config.js'); await build({...config,configFile:false});"`. Existing large-chunk and stale Browserslist warnings remain.
- `git diff --check` passed. No dependency/lockfile changes, credentials or environment files are part of the release.
- New commands: `npm run test:save-agent --prefix server`, `npm run test:save-agent --prefix client`. Disposable integration opt-in: set `SAVE_TEST_MYSQL=1` and `SAVE_TEST_PORT` to a dedicated local non-3306 port, then `npm run test:save-agent:integration --prefix server`. It creates/drops a uniquely named synthetic test database and never reads application DB settings for the test connection. Never point it at a real database instance. Template parity tests require this repository's base commit in local Git history.

## Limitations

- Previous admin Print Special Bill operations were not persisted. They cannot be reconstructed or counted as generated; the new counts describe Save Agent snapshots only. Existing manual-price invoice records are a different feature and are untouched. Existing courier tracking is reused regardless.
- A generated snapshot is deliberately immutable. Subsequent address/product/amount/tracking edits do not rewrite an already generated bill. A controlled bill-revision workflow is not included. Pending previews use current queue data; generation rechecks current database data.
- Browser/printer hardware output and physical delivery to a printer cannot be confirmed by the application. Automated tests cover rendered documents and print invocation, not a physical printer. A staging device/print-dialog smoke test is still required.
- Newly eligible orders are prioritized on the first page; users browsing later pages retain their page. Missing historical transitions use creation time. Large deployments should monitor query timings before adding indexes based on their own execution plans; no production query plan was inspected.

## Changed files

New:
- `SAVE-AGENT.md`
- `database/save-agent-migration.sql`
- `client/src/pages/save-agent/SaveAgentDashboard.jsx`
- `client/src/utils/courierBill.js`
- `client/test/save-agent.test.js`
- `server/src/routes/save-agent.routes.js`
- `server/src/services/save-agent.service.js`
- `server/test/save-agent.test.js`
- `server/test/save-agent-integration.test.js`

Modified:
- `client/package.json`
- `client/src/App.jsx`
- `client/src/components/DashboardLayout.jsx`
- `client/src/pages/admin/EmployeesPage.jsx`
- `client/src/pages/admin/OrdersPage.jsx` (extract existing courier template only)
- `client/src/utils/roles.js`
- `server/package.json`
- `server/src/app.js`
- `server/src/middleware/auth.js`
- `server/src/routes/employees.routes.js`
- `server/test/calling.test.js` (adjust existing email-query mock to the role-aware query; assertions retained)

The original working repository, unfinished Fardar work and existing Calling Agent release were not edited. No changes were staged or committed.
