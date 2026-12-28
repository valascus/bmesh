# Block fetching, request scheduling, refresh and error scoping

Status: Accepted (2026-12-22, P3 exit). Source: the master plan D-7 (amended), D-8, D-27, D-28, INV-3, INV-8, INV-14, INV-15 (deviations D-P3-1 to D-P3-8).

Finance queued "hundreds of loads": exact-gap ranges issued a small request almost every scroll frame, the LRU evicted rows the user was working on, nothing aborted a request for rows the user had scrolled past, every grid on a page competed for the network without a shared cap, a refresh emptied the screen and refetched every expanded group, and one failed page turned the whole grid into an error. This ADR records the four decisions that replace that behaviour.

## Decision 1 (D-7, amended): block-aligned fetching

- Rows are fetched in blocks aligned to the adapter's page (`capabilities.pageSize`, default 50; server 50), keyed by `(canonicalQueryKey, scope, blockIndex)` in `fetch/block-cache.ts`.
- The pinned set is the visible rows plus `prefetchRows` each side (D-P3-2). Pinned blocks are never evicted. The rest is an LRU touched on projection, capped at `maxBlocks` (100) per grid. Eviction never drops a block holding the focused, open, editing, draft or keep-on-top row, or a row the app retains (INV-8, `retained`). A later request for an evicted block counts as `refetchAfterEviction`, not a duplicate.
- **Amendment 2026-12-21 (council budgets r2, owner sign-off).** "Prefetch 1 block in the scroll direction" is replaced by: prefetch in the scroll direction; one request may span contiguous missing blocks up to the adapter's declared maximum page (`capabilities.maxPageSize`, else the grid's `maxRowsPerRequest`, default 500; D-P3-3), and on a sequential scroll a speed-scaled read-ahead fills one request. Why: PF-VS requires bmesh to issue no more requests than another grid (2 against 26 for a ~1,000-row scroll at 100 ms before the change). Measured after the change: 2 against 2, 1,000 rows fetched each, 18.5 ms against 128 ms to real rows.
- Keep-alive is one block of hysteresis. Requests whose blocks all leave window + prefetch + keep-alive are aborted; requests still queued are dropped without taking a slot.
- Fling: above 2,000 rows/s nothing is fetched until the velocity, measured from scroll deltas, decays to 0 after `settleMs` (80) without a scroll event. One settle timer per grid, cleared on `stop`/`destroy`.
- Every response is applied only if its block is still `loading` at the request's epoch under the current key (INV-3). A refresh, a query change, a stop or an adapter swap bumps the epoch; late responses are `stale-dropped`.
- **D-P3-1 (closed 2026-12-22).** The block cache is the only store of flat rows, for offset, cursor and no-count views; grouped views use the same cache per group. The row cache and the range planner of P1 are deleted. Cursor views and lists without a count follow D-P3-21 and D-P3-22 of the P3 plan; the order of patches and answers is D-P3-23.

## Decision 2 (D-8): one app-owned request scheduler; transport is separate

- `@bmesh/core` owns `RequestScheduler`, `FetchPriority`, `ScheduleOptions`, `SchedulerCancelledError` and `createRequestScheduler({ maxConcurrent, fairness })`; `@bmesh/adapter-kit` re-exports them. Priorities: `visible` > `interactive` > `group-expand` > `overscan` > `prefetch` > `aux`. Within one priority, owners are served round-robin.
- `createGrid({ requestScheduler })` / `useGridApi({ requestScheduler })` takes the app's instance (read once per `gridKey`). Each grid is one owner. Without the option a grid uses a private scheduler with `maxConcurrent: 4`; **D-P3-5**: the private scheduler starts a task synchronously when nothing is queued and a slot is free (`startWhenIdle`), while a shared one keeps the microtask burst ordering.
- The transport (`GridTransport`, `createFetchTransport`) has headers, timeout, retry and error normalisation, and no queue. Retries happen only there (0 in tests).
- Rejected: a limiter inside the transport (it cannot see the grid's window and double-books retries); TanStack Query inside bmesh.

## Decision 3 (D-27): refresh semantics

`api.refresh(opts?: { mode?: "revalidate" | "reset"; selection?: "keep" | "clear" })`.

- `revalidate` (default) is stale-while-revalidate. Rows stay on screen; every block of the current key is marked stale (`markAllStale`) and in-flight requests of the old epoch are aborted; the next plan refetches the window first (reason `{ kind: "refresh", mode: "revalidate" }`); off-window blocks are refetched only when they re-enter the window (`stale-revalidate`). Expansion, focus, open row and scroll are kept. The observed end of the data is revalidated too, so a server-side shrink clamps the scroll (E-24).
- `reset` clears the current key's cache and scrolls to the top (`{ kind: "refresh", mode: "reset" }`).
- `selection: "clear"` clears the selection (finance's hard refresh). Expansion is always preserved (INV-19).
- `refetch()` stays as a `@deprecated` alias of `refresh({ mode: "reset" })`.
- **D-P3-6 (closed 2026-12-22).** `revalidate` and `invalidate` keep the rows of every view. In a cursor view the pages up to the window are read again, because old cursors point into moved rows.
- **D-P3-7.** `refresh` and `retry` return `AdapterResult<void>` synchronously, like `refetch` and `invalidate` before them, not the `Promise` of the master plan's §7.14 sketch. Completion is observable through `queryState` and `onDataSettled` (P8). Making them async would change `refetch`'s existing signature.

## Decision 4 (D-28): error model and scoping

- `GridError.kind` includes `timeout`, `auth`, `forbidden` and `not-found`, with `status?`, `code?` and `retryable`.
- **Abort is not an error (INV-14).** A caller abort (scroll-away, supersession, stop, destroy, `cancelOwner`) returns the block to `missing` (or `stale` if it still has rows) and never reaches public error state. A timeout is `GridError{ kind: "timeout", retryable: true }` scoped to its block.
- **Errors are scoped to blocks (INV-15).** A failed request puts only its blocks into `error`; a failed revalidation keeps the block's rows. **D-P3-4**: an errored block is never re-requested by a plan, so a failing block cannot loop; it is retried by `api.retry()` (chosen over a per-block `retryBlock(scope, blockIndex)`: one call covers the window, which is what the inline row and the body error state need, and group nodes keep `retry(pathKey)` in the group tree) or by a refresh.
- The grid-level `error` state applies only when every block of the visible window failed and nothing is on screen for it (no rows in those blocks, no `lastGood` of the previous key). Otherwise the grid stays `success`/`refreshing` and `queryState.blockError` carries the error of the first failed visible block; `<BMesh>` renders it as an inline "Try again" row through the `renderError` slot (`hasRows: true`). Scrolling away clears it; scrolling back shows it again without a request.
- **Amendment 2026-12-28 (the owner; item 6 of `docs/plans/api-plan.md`): answers are checked where they land.** The one place that sends rows, groups and lines (`request` in the fetch scheduler) checks the answer before a page that was cut short is completed: a result, the `kind` that was asked for, a list, groups of the right field, and in each list an id that is a text, not empty and there once. Anything else is an error of its blocks that says what was expected: `validation`, or `adapter` when there is no result at all. Before, such an answer left the grid `loading` for ever or left a row that never loaded (one id twice, T-LV-47). Three things stay legal: a row that is on two pages because it moved, inline children of another kind than the next level (they are asked for), and an id that is there twice among the lines of a row (each line gets an id of its own in the grid). What an adapter throws is `unknown` and no longer `network`, because nobody says that it was the network. `InMemoryAdapter` holds local rows to the same rule: `setData` throws before anything changes, and an adapter made with bad rows answers every read with the error until good ones come, because a throw while a page renders would take the page down. The check is one pass: about 0.002 ms for 100 rows. For local rows it runs at the first read, and it fills the map by id that `setData` compares the next rows with.
- `destroy()` aborts block, group-child and row-children requests and calls `requestScheduler.cancelOwner(owner)`; `stop()` does the same, so a shared scheduler frees its slots for the other grids.

## Consequences

- Measured at P3 exit on the §10.1 finance-split fixture (two grids, 200k rows, 30 columns, 120 ± 40 ms latency): PF-JUMP 4 requests per grid for a 0 → 90% jump plus fling (budget 6); PF-FETCH-REFRESH 2 per grid (budget 10; 3 in the T-BC-13 unit test); PF-MEM 2.6–4.5 MB heap per grid at the cache cap (budget 40 MB); PF-LEAK 0.08 MB, 0 listeners, 0 timers over 200 StrictMode cycles. PF-JUMP, PF-FETCH-REFRESH and PF-LEAK gate. **D-P3-8**: PF-MEM does not gate yet, because the cache-cap session leaves +3 DOM listeners at the same scroll position and that is not yet explained.
- `queryState` gains `blockError` on `success` and `refreshing`; consumers that switch on `kind` keep working.
- Apps that called `refetch()` to reload in place now scroll to the top (it is `reset`); `refresh()` is the in-place reload.

## Note, 2026-12-28

The deprecated `refetch()` alias is removed. The draft source of the edit seams is removed too: new items live outside the grid’s blocks, and an app keeps rows of its own from eviction with `blockCache.retained`.

Open detail and child rows of a page that lands above the window move the window to other rows of the list. When no row on screen keeps its place, because none was loaded, the landing plans once more. That asks only for blocks that are missing (reason `window`).
