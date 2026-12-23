# Live updates via mixed patches, server-authoritative ordering

> **Note, 2026-12-23.** The decision holds. Added since: live changes can wait until the app shows them
> (the `deferredLive()` option, [ADR-0024](./0024-live-refresh-modes.md)), and a `group-update` patch changes a group
> row. What holds now is on the [Live updates](../../apps/docs/src/content/docs/live-updates.md) page and in the
> section on grouped views below.

`adapter.subscribe?(observer)` is optional. When implemented, it emits batched arrays of typed patches: `cell-update | row-update | row-insert | row-delete | row-move`, plus an `onInvalidate` channel. All patches address rows by `Row ID`, derived via a required `getRowId(row)` config. The grid never silently reorders rows or applies filter side-effects when a patched value changes a sort/filter key — the adapter must emit a `row-move` or `row-delete` patch itself. `InMemoryAdapter` follows the same contract internally. The grid buffers patches and applies them per animation frame; under load, only `cell-update` patches coalesce per `(rowId, field)`, structural patches preserve order.

Cell-level granularity is the finance hot path: ticker feeds emit thousands of cell updates per second, and re-rendering whole rows would defeat the perf win. Server-authoritative ordering is the corollary of the pull model — if the grid silently re-sorted on every patch, the UI would diverge from the adapter's view of "row 4 of result set." Patch-driven side effects belong to whoever owns the data, which is the adapter.

## Grouped views

The grid does not work out groups: which group a row is in, and the counts and sums of a group, are the adapter's. So a patch can make a grouped view wrong in a place that the patch does not name. Until council v2-budgets r9 any live patch had the list of groups and the rows of every open group read again, whatever it changed: 14 requests a second under a stream, at the speed of the server. Now (accepted 2026-12-23):

1. **A new value is read for only when the view names its field.** Every part of the query counts: the filter, the groups, the sort and the aggregations, also those that `totals()` adds. Names are compared as a whole. A query may call a column by its id or its `serverKey`: then the field of that column is named, and every field when it has none. With a search, `params` or computed columns every field is named, because the grid cannot see which ones they read. In a `row-update` a field has changed when it differs from `previousRow`, or from the row that the grid has. A row that gets another id counts too. Any other new value is shown and costs no request.
2. **Any other patch reads the groups at once, then at most once a second while patches keep coming**, never before the last read has landed, and once after the last patch. The new values on screen do not wait. The second is a constant, and a timer tells when it is over: a clock can jump. So many patches that the queue gives up on them (`patch-queue-overwhelmed`) count like one.
3. **Not everything waits.** The user's own save (`origin: "save"`), `refresh()`, `invalidate()`, `onInvalidate` and a `group-update` act at once. A stop or a change of the query drops the wait, and the first change after it reads at once. When the live mode becomes `defer`, what the waiting read would have brought waits with the rest, for the apply.
4. **What is old says so.** Counts of the selection are not exact from the patch on, not from the read on.
5. **A value is merged into every answer that is on its way**, for the rows of a group as in flat views. So is a `group-update`, for the row of its group. Rows that came inline with their group before the value are asked for when the group is opened.
6. Each read says why: `reason.detail` is the field with the part of the query that names it, such as `amount (aggregations)`, or the kind of the patch. `diagnostics.getCounters().groupReadsSkipped` counts the values that cost nothing.

**So an adapter has to say what else changed.** A group row can show something that no field in the query explains: when it last changed, a sum of the server's own, a filter that reads a column without a field. The adapter sends a `group-update` or `onInvalidate` for it. Until then that group row is old. And it sends a true `previousRow`: for a row that the grid has not loaded, nothing else tells that a field changed. `adapterContract` checks it with the option `changeRow`.

In the deferred mode (ADR-0024) nothing is read until the apply, as before.

## Considered Options

- Cell-only patches; structural changes require `onInvalidate` + refetch — rejected; refetch is too expensive for "an order was filled" events.
- Row-only patches (full row each update) — rejected; defeats the cell-level perf optimization on wide rows.
- In a grouped view: read again for every patch — was the rule until r9; a refresh that nobody asked for and nobody can explain is the pain that this grid is made to end.
- In a grouped view: an option for the second — not now; a server that needs fresher groups has `group-update`, and an option can come later without a break.
- Grid auto-reorders when a patched value changes the sort key — rejected; breaks server-authoritative contract for non-trivial backends.

## Consequences

- `getRowId` is required configuration; implicit indices are not row IDs and the grid will refuse to start without one when live updates are enabled.
- Adapters that emit cell updates without corresponding row-moves on sort-key changes will visibly produce wrong row order until the user re-sorts. This is correct behavior; the bug is in the adapter.
