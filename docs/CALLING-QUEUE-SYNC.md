# Calling queue synchronization

## Root cause and investigation

Design Team submits a numeric status ID to PATCH /api/orders/:id/status. The backend validates assignments and active status rows using trimmed lowercase names, persists orders.status_id, and appends status history. The alternate production progress endpoint also persists orders.status_id. No calling-state backfill is necessary.

The old queue used exact case-sensitive BINARY s.name membership, while saves used exact JavaScript string membership. Production accepted editing send but calling rejected it. This was reproduced in disposable MySQL: the original query returned zero for an order pointing to a lowercase/space variant; the corrected endpoint returned it. Separately, CallingDashboard had no background polling. Eligible results stayed stale until a filter change/manual refresh, and oldest-first sorting put newly eligible orders on later pages.

Eligibility already joined CURRENT orders.status_id to order_statuses. History supplies only sorting timestamps, not membership. Production was not accessed: these are confirmed code defects and isolated reproductions, not an assertion that specific live rows or deployed versions were inspected.

## Implementation

List, production filter, agent history access and save use consistent case/space normalization. Only Editing Send and Correction Send qualify. Editing Sent, Editing Done, Correction Done and Correction remain excluded. IDs are not hard-coded. No status records are renamed or created. Existing orders referencing inactive send rows remain eligible; active flags still restrict selecting new production transitions through existing permissions.

Visible dashboards poll five seconds after the previous GET finishes. Returning from a hidden tab refreshes immediately; hidden tabs do not poll. GETs have a ten-second timeout and recover automatically. One logical request runs at a time. Filters/search abort obsolete requests; search remains debounced 300ms and filter changes reset page one. Empty final pages clamp to the last page. Cards are keyed/deduplicated by ID. Count and page share a consistent read-only transaction and no-store responses.

Priority remains Not Called, Call Back, No Answer, then other statuses. Within a group, recorded transitions into the CURRENT send status sort newest first. Legacy rows without transition history retain oldest-created fallback sorting. No timestamps are fabricated. Direct external SQL changes without history become eligible but cannot reliably receive newest-transition priority.

Saves pause/abort polling, apply the acknowledged version, then refresh. All seven calling statuses, notes/history and request-ID idempotency remain intact. Saving does not remove production eligibility; explicit calling filters or pagination may legitimately move an order from the current page. Production-ineligible orders leave the active queue on the next successful poll.

Drafts (selection, notes, base version and retry ID) live separately from refreshed rows in a dashboard-level map. They survive polling, reordering, filters/pages and removal. Off-page drafts can be inspected/copied/discarded and restore when the order reappears. They are memory-only, not localStorage; leaving/reloading the dashboard loses them. Concurrent changes require explicit review/rebase without automatically changing selection/text. Lost-response retries retain the original request ID and version even if a poll observes the successful save. Existing notes-only behavior remains unchanged: a status change is required for a new history entry.

## Migration and deployment requirements

No new migration or automatic status-data correction is required. Existing Calling Agent tables and seventh-status migration remain prerequisites. Editing Sent must not be silently renamed or mapped. If live orders were assigned that status incorrectly, any correction is a separate business/data decision requiring review; none was executed.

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
- docs/CALLING-QUEUE-SYNC.md

## Validation

56 unit/render tests passed across Calling Agent, live polling/drafts, Call Now, Correction, production-status and designer performance. 15 Calling MySQL/HTTP integration tests passed (including suite parent). Tests reproduce the original query mismatch and cover Design Team transitions, removal, case/space/inactive rows, Sent exclusion, historical orders, priority, search/filters/pages/counts, sequential/idempotent saves, preserved assignment/progress, hidden-tab behavior, stale requests, failed polls, draft retention and actual card rendering against refreshed props.

Integration tests explicitly target a disposable 127.0.0.1 MySQL port (53317) and create/drop their own synthetic database, never production. No customer, assignment, commission, production workflow or Fardar source was modified. No commit, push or deployment was performed.

Backend build, changed-module syntax checks and git diff --check passed. The standard frontend CLI encountered the existing Windows esbuild config-loader directory-permission error. The final frontend source built successfully through Vite with the same imported config and configFile:false, without an application configuration change. Existing Browserslist age and large-bundle warnings remain. No interactive-browser or live-production validation is claimed. The disposable MySQL instance started for this task was stopped after testing.
