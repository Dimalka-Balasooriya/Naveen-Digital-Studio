# Calling queue synchronization

## Root cause and investigation

Design Team submits a numeric status ID to PATCH /api/orders/:id/status. The backend validates assignments and active status rows using trimmed lowercase names, persists orders.status_id, and appends status history. The alternate production progress endpoint also persists orders.status_id. No calling-state backfill is necessary.

The old queue used exact case-sensitive BINARY s.name membership, while saves used exact JavaScript string membership. Production accepted editing send but calling rejected it. This was reproduced in disposable MySQL: the original query returned zero for an order pointing to a lowercase/space variant; the corrected endpoint returned it. Separately, CallingDashboard had no background polling. Eligible results stayed stale until a filter change/manual refresh, and oldest-first sorting put newly eligible orders on later pages.

Eligibility already joined CURRENT orders.status_id to order_statuses. History supplies only sorting timestamps, not membership. Production was not accessed: these are confirmed code defects and isolated reproductions, not an assertion that specific live rows or deployed versions were inspected.

## Implementation

List, production filter, agent history access and save use consistent case/space normalization. Editing Send and its legacy Editing Sent name both qualify under the single Editing Send filter. Correction Send remains separate. Editing Done, Correction Done and Correction remain excluded. The raw persisted name is also returned as production_status_raw for diagnostics. IDs are not hard-coded. No status records are renamed or created. Existing orders referencing inactive send rows remain eligible; active flags still restrict selecting new production transitions through existing permissions.

Visible dashboards poll five seconds after the previous GET finishes. Returning from a hidden tab refreshes immediately; hidden tabs do not poll. GETs have a ten-second timeout and recover automatically. One logical request runs at a time. Filters/search abort obsolete requests; search remains debounced 300ms and filter changes reset page one. Empty final pages clamp to the last page. Cards are keyed/deduplicated by ID. Count and page share a consistent read-only transaction and no-store responses.

Priority remains Not Called, Call Back, No Answer, then other statuses. Within a group, recorded transitions into the CURRENT send status sort newest first. Legacy rows without transition history retain oldest-created fallback sorting. No timestamps are fabricated. Direct external SQL changes without history become eligible but cannot reliably receive newest-transition priority.

Saves pause/abort polling, apply the acknowledged version, then refresh. All seven calling statuses, notes/history and request-ID idempotency remain intact. Saving does not remove production eligibility; explicit calling filters or pagination may legitimately move an order from the current page. Production-ineligible orders leave the active queue on the next successful poll.

Drafts (selection, notes, base version and retry ID) live separately from refreshed rows in a dashboard-level map. They survive polling, reordering, filters/pages and removal. Off-page drafts can be inspected/copied/discarded and restore when the order reappears. They are memory-only, not localStorage; leaving/reloading the dashboard loses them. Concurrent changes require explicit review/rebase without automatically changing selection/text. Lost-response retries retain the original request ID and version even if a poll observes the successful save. Existing notes-only behavior remains unchanged: a status change is required for a new history entry.

## Migration and deployment requirements

No new migration or automatic status-data correction is required. Existing Calling Agent tables and seventh-status migration remain prerequisites. The later operator audit confirmed orders were persisted under legacy Editing Sent. It is now an explicit calling-only alias, not a database rename or production-workflow change. Do not merge, rename or migrate status rows or existing orders.

After separate approval, deploy both API and frontend, restart the API, verify the current bundle and exercise send transitions in two sessions. No new environment variables, credentials, WebSockets or paid service. Polling is near-real-time, not a strict five-second delivery guarantee; latency, hidden tabs, saves and failures delay synchronization. Monitor load (roughly up to 12 queue requests/minute per visible idle dashboard) against a realistic dataset.

For a separately authorized READ-ONLY live mapping audit, an operator may use:

```sql
SELECT s.id,s.name,HEX(s.name) AS name_bytes,s.is_active,COUNT(o.id) AS order_count
FROM order_statuses s LEFT JOIN orders o ON o.status_id=s.id
WHERE LOWER(TRIM(s.name)) IN ('editing send','editing sent','correction send')
GROUP BY s.id,s.name,s.is_active ORDER BY s.id;
```

Compare a missing order's current status_id/name, deleted/archive flags and GET /api/calling/orders?search=ORDER_ID response with selected filters/page. No production audit or UPDATE was run here.

## Changed files

- client/package.json
- client/src/pages/calling/CallingDashboard.jsx
- client/src/utils/callingQueue.js
- client/test/calling-queue.test.js
- server/src/services/calling.service.js
- server/src/routes/calling.routes.js
- server/test/calling.test.js
- server/test/calling-release-regression.test.js
- server/test/calling-production-alias.test.js
- server/package.json
- docs/CALLING-QUEUE-SYNC.md

## Validation

56 unit/render tests passed across Calling Agent, live polling/drafts, Call Now, Correction, production-status and designer performance. 15 Calling MySQL/HTTP integration tests passed (including suite parent). Tests reproduce the original query mismatch and cover Design Team transitions, removal, case/space/inactive rows, non-send exclusion, historical orders, priority, search/filters/pages/counts, sequential/idempotent saves, preserved assignment/progress, hidden-tab behavior, stale requests, failed polls, draft retention and actual card rendering against refreshed props.

Integration tests explicitly target a disposable 127.0.0.1 MySQL port (53317) and create/drop their own synthetic database, never production. No customer, assignment, commission, production workflow or Fardar source was modified. No commit, push or deployment was performed.

Backend build, changed-module syntax checks and git diff --check passed. The standard frontend CLI encountered the existing Windows esbuild config-loader directory-permission error. The final frontend source built successfully through Vite with the same imported config and configFile:false, without an application configuration change. Existing Browserslist age and large-bundle warnings remain. No interactive-browser or live-production validation is claimed. The disposable MySQL instance started for this task was stopped after testing.

## Follow-up: production Editing Sent alias

The operator supplied ID 13 = editing send (0 orders), ID 22 = Editing Sent (1468 total / 1455 active), and ID 23 = Correction Send (1951 total / 1945 active). These are supplied production audit results, not a database inspection by this implementation. The earlier exclusion of Editing Sent therefore omitted the populated legacy editing-send stage; normalization and polling alone could not fix that.

Repository evidence: the original default-status migration puts editing sent immediately after editing done (sort order 4), and the default status list still uses Editing Sent with the cyan color. The newer designAllowedStatuses list introduced Editing Send in that same position/color. No separate business action or downstream processing for Sent versus Send was found. This supports treating the two names as one calling stage while preserving both production IDs.

Exact local Design Team flow: the option value is status.id; updateStatus submits Number(statusId); the backend UPDATE stores that ID unchanged. The current designer allowlist accepts editing send (ID 13 with the supplied fixture) and does not offer/accept Editing Sent (ID 22). A real HTTP regression confirms selecting ID 13 persists 13. There is NO hidden conversion to 22 in this isolated version. Existing admin/legacy clients can persist 22. Which deployed client/version originally wrote the production ID-22 orders cannot be established from order counts alone. The current production write flow and designer permissions are deliberately unchanged.

Both aliases now share list/filter/save/history eligibility; name-based matching avoids hard-coded IDs. The existing Editing Send API filter groups both names, while Editing Sent is not a new filter option. Five-second polling, request IDs, calling priorities, newest-current-transition ordering, deleted/archive guards, drafts and existing Correction Send behavior are unchanged. Status IDs and names, assignments, customers, commissions, progress and prior calling history are not rewritten.

The dedicated test uses synthetic IDs 13/22/23 on disposable local MySQL, checks the exact local designer-write behavior, both aliases under one filter, search/pagination, all seven calling statuses and notes, request replay, raw names, priority ordering, live transitions, removal, history access, role protection and unchanged order/status/assignment/commission/customer snapshots during calling operations. Run `npm run test:calling:production-alias --prefix server` with the same CALLING_TEST_MYSQL/CALLING_TEST_PORT opt-in as the existing integration suite. No new migration or data correction is required.

Follow-up validation: 56 unit/render tests passed; the existing Calling integration suite passed 15 tests and the new production-alias suite passed 6 tests (counts include suite parents). The new suite initially exposed an early test import initializing the pool before local settings; the import was moved after guarded disposable configuration and the full alias suite passed. No inherited DB_HOST/DB_PORT or root .env was present, so that failed initialization targeted the driver localhost default and was denied, not production. Backend build/syntax and diff checks passed. Frontend build passed via the same programmatic Vite fallback after the standard Windows config-loader restriction. No frontend source or production status-update code changed.
