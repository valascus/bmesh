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

## The contract of structural patches

The log, and the patches applied at once, are only right when all adapters mean the same by an index.

- The inserts, deletes and moves of an adapter are **successive steps**. Each index refers to the list after all patches before it, in the same push and in earlier ones.
- A row that only shifts because of another change is **not a move**. A move takes the row out at `fromIndex` and puts it in at `toIndex` of what is left.
- An adapter that does not know these places sends `onInvalidate`. With cursor pages, a cursor follows its row.

`InMemoryAdapter.setData` keeps it: deletes from the end, then the rows that changed their order, then inserts from the start. Before, it sent old and new places mixed, and one move per shifted row. In development the grid warns about patches that contradict each other (`contradicting-patches`). Whatever an adapter sent, `applyPending()` after an error and `refresh()` read everything again.

## Grouped views

A patch does not say where a row goes in a grouped view (ADR-0003). There, an insert, delete, move or new group count that waits always means the third case: the loaded groups stay, and scrolling past them reads the newer list.

## Which change wins

Requests and patches share one numbering (phase plan D-P3-23). A request is numbered when it reaches the adapter, a patch when it comes.

1. A value that waits is replaced by the one of a later answer. So the newest value wins when it is applied, also across a switch of the mode.
2. Inserts, deletes and moves are applied in place, in the order they came.
3. Refresh, reset, invalidate, a query change, start and another adapter read everything. What waited goes when their answer has landed.
4. If a read fails, nothing is lost: the list stays stale and `retry()` repeats it. Changes that come while it reads wait for the next one. This also holds for a new sort and for `stop()` with `start()`.
5. The pages of one refresh land together or not at all. If one fails, rows on screen stay, and blank places show the error with its retry.
6. Pages of one refresh with another total, or with a row in two places, are from before and after a change. They are read again, up to 4 times; then the list is marked.
7. A block that a refresh left behind (state `stale`) is of an older list. Patches are not applied next to it: it is dropped when it is off screen, otherwise the rows are read again.

## What cannot be detected

Only a message of the adapter tells of these for sure:

- Without an exact count: a row that is missing between two pages, because a row before it was deleted between the two requests.
- With an exact count: an insert and a delete between two pages of one refresh, when the total stays the same and no row comes twice.
- A cursor refresh that fails on its way can leave rows of two states on screen. The list is marked.
- With cursor pages and without a count: a page behind a cursor whose own row was deleted or moved, when the adapter then goes by the old offset. `InMemoryAdapter` does that.
- A value that changed without a message, until its row is read again.
- A grid without this option does not compare pages at all. A change between two pages of one refresh can skip or repeat a row there, without a mark, until the next refresh.

## Consequences

- Rejected: defer only (tickers need `apply`), and queueing in the app (the grid owns the order of patches and answers).
- The hooks cost every grid about 0.5 KB gzip.
- A grouped view is never patched in place (ADR-0003), so any row patch that waits means reading again.
