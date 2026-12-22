# Live refresh modes: apply at once, or wait for the app

Status: Accepted (2026-12-22). Amends ADR-0003. Source: master plan `the v2 plan` D-21, §7.14, §8.9.

ADR-0003 applies every live patch in the next frame. That suits a ticker. In a work list it moves rows while the user reads or clicks them, so the finance pages show "updates are available" and let the user decide.

## Decision

- `live.mode` is `apply` (the default, ADR-0003 unchanged) or `defer`. In `defer`, patches and invalidations of the adapter wait. `snapshot.live` tells that the list is stale, since when, why and how many changes wait.
- The app shows them with `applyPending()`. Patches are applied in place. After an invalidate, a `markStale()` or an answer that cannot be told apart from the patches, the rows on screen are read again (reason `apply-pending`) and stay until the answer is there.
- The mode is an opt-in import, `deferredLive()`, like `childRows()`. A grid without it carries only the hooks.

## Which change wins

Requests and patches share one numbering (phase plan D-P3-23). A request is numbered when it reaches the adapter, a patch when it comes.

1. A value patch is not applied to a row that a later request brought. That answer has the change, or a newer one.
2. Inserts, deletes and moves are applied in the order they came. If any answer landed while they waited, the rows are also read again.
3. Refresh, reset, invalidate, a query change, start and another adapter read everything. They replace what waits.
4. If `applyPending()` has to read and fails, the list stays stale and `retry()` repeats it. Changes that come while it reads wait for the next one.

## What the user sees meanwhile

- The list keeps its own positions. When a scroll needs rows, the request asks for the place where the server has them now, given the inserts and deletes that wait. Scrolling a list with new rows on top continues it instead of repeating rows.
- An answer can still contradict the rows on screen, when the server changed without saying so. The rows stay, and the list is marked stale.
- Rows that come in by a scroll have the server's current values. The list is not a snapshot of one moment.

## Consequences

- Rejected: defer only (tickers need `apply`), and queueing in the app (the grid owns the order of patches and answers).
- The hooks cost every grid about 0.6 KB gzip.
- A grouped view is never patched in place (ADR-0003), so any row patch that waits means reading again.
