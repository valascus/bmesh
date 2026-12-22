# Live refresh modes: apply at once, or wait for the app

Status: Accepted (2026-12-22). Amends ADR-0003. Source: master plan `the v2 plan` D-21, §7.14, §8.9.

ADR-0003 applies every live patch in the next frame. That suits a ticker. In a work list it moves rows while the user reads or clicks them, so the finance pages show "updates are available" and let the user decide.

## Decision

- `live.mode` is `apply` (the default, ADR-0003 unchanged) or `defer`. In `defer`, patches and invalidations of the adapter wait. `snapshot.live` tells that the list is stale, since when, why and how many changes wait.
- The app shows them with `applyPending()`. Patches are applied in place. After an invalidate, a `markStale()` or an answer that did not fit, the rows on screen are read again (reason `apply-pending`) and stay until the answer is there.
- The mode is an opt-in import, `deferredLive()`, like `childRows()`. A grid without it carries only the hooks.

## The list while changes wait

The list on screen is the list of when the first change came, plus what the user asked for since. Its size, order, totals, group counts and values change only by an apply or by an act of the user.

- **One log.** The inserts, deletes and moves that wait lead from that list to the one of the server. A request asks for the place where the server has the rows now. In the answer, inserted rows are taken out, deleted ones put back, and values that wait are what they were.
- **An answer has to fit.** The server's count less the log is the size of the list, and no loaded row comes twice. A page that crossed a change is asked for again.
- **No guess.** When an answer does not fit, or the log cannot tell, it is dropped and the list is marked stale. Loaded rows stay and nothing more is requested. When the user scrolls to a row that is not loaded, the rows on screen are read again as one newer list. The mark stays until the app applies.

A patch does not say where a row goes in a grouped view (ADR-0003). There, an insert, delete, move or new group count that waits always means the third case: the loaded groups stay, and scrolling past them reads the newer list.

## Which change wins

Requests and patches share one numbering (phase plan D-P3-23). A request is numbered when it reaches the adapter, a patch when it comes.

1. A value that waits is replaced by the one of a later answer. So the newest value wins when it is applied, also across a switch of the mode.
2. Inserts, deletes and moves are applied in place, in the order they came.
3. Refresh, reset, invalidate, a query change, start and another adapter read everything. What waited goes when their answer has landed.
4. If a read fails, nothing is lost: the list stays stale and `retry()` repeats it. Changes that come while it reads wait for the next one.

## Consequences

- Rejected: defer only (tickers need `apply`), and queueing in the app (the grid owns the order of patches and answers).
- The hooks cost every grid about 0.5 KB gzip.
- A grouped view is never patched in place (ADR-0003), so any row patch that waits means reading again.
