# Live refresh modes: apply at once, or wait for the app

Status: Accepted (2026-12-22). Amends ADR-0003. Source: the master plan D-21, §7.14, §8.9.

ADR-0003 applies every live patch in the next frame. That suits a ticker. In a work list it moves rows while the user reads or clicks them, so the finance pages show "updates are available" and let the user decide.

## Decision

- `live.mode` is `apply` (the default, ADR-0003 unchanged) or `defer`. In `defer`, patches and invalidations of the adapter wait. `snapshot.live` tells that the list is stale, since when, why and how many changes wait.
- The app shows them with `applyPending()`. Patches are applied in place. After an invalidate, a `markStale()` or an answer that did not fit, the rows on screen are read again (reason `apply-pending`) and stay until the answer is there.
- When the mode becomes `defer` while a grouped view waits to read its groups for a change of before (ADR-0003), that read is not made: the list is marked as out of date, and the apply reads it.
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
- A push belongs to **one query**: the one that comes with it (`onPatches(patches, query)`), else the last one that the adapter was asked for. A grid that shows another query by now takes it as an invalidate when one of the patches can change what it shows: an insert, a delete, a move, or a new value of a field that its own query names (whole names; ADR-0003 says what counts as named). Other new values are applied in place, or wait like any other with the option, and cost no request. This holds also without the option. So a sort or a search that is taken back before its answer cannot put a row in the order of the other list.
- An **empty push** says that rows changed that the query does not show. A grid that shows this query ignores it, so nothing waits for a row that its filter hides. A grid that shows another one reads again. `InMemoryAdapter.setData` sends it for two grids with other filters on one adapter.
- An adapter that does not know these places sends `onInvalidate`. With cursor pages, a cursor is a place between two rows. It follows every change, also when the row before it is deleted or moved. An adapter that cannot tell where the place is now answers with an error and sends `onInvalidate`, so no row is skipped.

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

8. The pages that confirm an apply land together too: a row that one page gives up is in another.
9. A row that is not loaded, or that moves twice, is not placed in the list. The rows are read again first.
10. A newer list is read only when a _place_ in the viewport has no row. What a refresh left behind there counts as no row, also when the page that would replace it is given up. The grid does it by itself once for each act of the user: a scroll (also back to a place), another size, a group that opens or closes. A page that is given up again, or its answer, is no new reason. An insert, a delete or a move that comes since, an apply, a refresh and `retry()` are. An apply moves blocks, so a row can be in the block before the one of its number.

11. An answer is judged by the list that was on screen when the page was asked for. When an apply made another list since, or the user scrolled the page away, it tells nothing: not what is on screen, not that the list is stale.
12. A read of an apply or a refresh is answered when a page of it has landed. If a scroll drops all of them it goes on for the rows that are on screen then.
13. A patch that cannot be a step from the list on screen (another row is at that place, the row is there already, or the place is past the end) makes the next apply read the rows again.
14. A value that gives a row another id is a change of the list, and the log cannot place it. The loaded rows stay, and the next apply reads them again. Without this option the list is read once, with the detail `row id`, as a grouped view does. That read waits while an editor is open on the row, and is not made when another one has brought the row by then. For the selection it is a new row: the mark goes with the old id.

## The user's own saves

A save of cell editing is an act of the user, so its answer does not wait. It reaches the grid as a value patch with `origin: "save"`:

- It is in the list at once, in both modes, before the next frame. An invalidate in the same frame does not drop it.
- A value of the same field that waits from before it is over. Every other change goes on waiting, also one of the same row.
- The echo of the save is not a change: it does not wait and is not counted.
- In a grouped view a saved value that the view does not name costs nothing, and any other is read at once (ADR-0003). But the row stays in its group while other changes wait: reading the groups again would show those. The list is marked, and the apply reads them.
- When a cell is in doubt, editing reads its row. A value in it that also waits goes on waiting. One that nothing has told yet shows at once: this one row can then be newer than the rows around it, until the apply.

A deleted row, a move and a lock wait like everything else, also for a row whose editor is open.

## Selection

The selection is about the list on screen. A change that waits is heard only by what is being read (a Shift-range, an action). The rest hears it when it is applied, or when the rows are read again:

- A row whose deletion waits stays selected, and can be selected. It leaves the selection with the apply.
- A count is the one of the list on screen until then. It is `approximate`, and so is a sum, while a change waits that can matter for it: an action gets the rows of the server.
- A Shift-range over rows that are not loaded is read through the log. When nothing tells where the rows are (an invalidate or a grouped view that waits), it selects nothing and says that the rows changed.
- An action gets the rows of the server. A ticked row that the server does not have any more leaves the selection.

## A list that is stale again right after an apply

An apply in place is complete at once. The pages around the changed rows are then read again, to confirm it. When such a page cannot be placed, it is refused: the rows stay as they are, and the list is marked (`pendingCount` 0) until the next apply, which reads from the start. That is the case when

- an invalidate came while the page was on its way (T-LV-58), or
- a cursor view asked for it with a cursor that the adapter cannot place any more. `InMemoryAdapter` keeps the last 10,000 or so steps of one view; a cursor from before a change of view is outdated, and it answers `aborted` with an invalidate (in-memory seed 120074).

The mark is right in both cases: nobody has confirmed the rows on screen.

A place on screen that has no row after such a refusal is a gap, and the list is read again as a newer one, once. Since 2026-12-28 that holds for the last places of a list too, where nothing is drawn: without a count, nothing else said that they were missing.

## What it costs in requests

- A page asks for each of its rows that waits to move, and is not loaded, at the place where it went: one row per request, at most 5 per page. More of them make the list stale instead.
- That place can also be the last row of another page that the server cut short. Then one row is asked for twice at the same time. It is never asked for more often, because a place is in one page only, and one row at most waits to move there. The two do not share an answer: one of them could take a value for newer than it is.

## What cannot be detected

Only a message of the adapter tells of these for sure:

- Without an exact count: a row that is missing between two pages, because a row before it was deleted between the two requests.
- With an exact count: an insert and a delete between two pages of one refresh, when the total stays the same and no row comes twice.
- Without this option, and when the server cuts its pages short without `maxPageSize`: an insert and a delete between the two parts of one page, when the total stays the same. The row at the seam is then missing. With another total, or when a row is in both parts, the page is asked for again (T-BC-43).
- An action that reads its rows in several pages: a selected row that moves from the pages to come to one that was read, while another row goes and one comes. The total and the row at the seam stay the same, and the row is missing.
- A cursor refresh that fails on its way can leave rows of two states on screen. The list is marked.
- A value that changed without a message, until its row is read again.
- A grid without this option does not compare pages at all. A change between two pages of one refresh can skip or repeat a row there, without a mark, until the next refresh.

## Consequences

- Rejected: defer only (tickers need `apply`), and queueing in the app (the grid owns the order of patches and answers).
- What is left in every grid costs 0.5 KB gzip (core-only) and 0.6 KB (a-typical), with the fixes of `InMemoryAdapter`. The mode puts its methods on the api and stands between the adapter and the grid by itself; fetch and projection ask it through one object.
- The order and the counts of a grouped view are never patched in place (ADR-0003), so any row patch that waits means reading again, also a value that the view does not name: that rule is for changes that show at once.
