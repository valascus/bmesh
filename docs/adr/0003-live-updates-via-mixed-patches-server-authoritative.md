# Live updates via mixed patches, server-authoritative ordering

`adapter.subscribe?(observer)` is optional. When implemented, it emits batched arrays of typed patches: `cell-update | row-update | row-insert | row-delete | row-move`, plus an `onInvalidate` channel. All patches address rows by `Row ID`, derived via a required `getRowId(row)` config. The grid never silently reorders rows or applies filter side-effects when a patched value changes a sort/filter key — the adapter must emit a `row-move` or `row-delete` patch itself. `InMemoryAdapter` follows the same contract internally. The grid buffers patches and applies them per animation frame; under load, only `cell-update` patches coalesce per `(rowId, field)`, structural patches preserve order.

Cell-level granularity is the finance hot path: ticker feeds emit thousands of cell updates per second, and re-rendering whole rows would defeat the perf win. Server-authoritative ordering is the corollary of the pull model — if the grid silently re-sorted on every patch, the UI would diverge from the adapter's view of "row 4 of result set." Patch-driven side effects belong to whoever owns the data, which is the adapter.

## Considered Options

- Cell-only patches; structural changes require `onInvalidate` + refetch — rejected; refetch is too expensive for "an order was filled" events.
- Row-only patches (full row each update) — rejected; defeats the cell-level perf optimization on wide rows.
- Grid auto-reorders when a patched value changes the sort key — rejected; breaks server-authoritative contract for non-trivial backends.

## Consequences

- `getRowId` is required configuration; implicit indices are not row IDs and the grid will refuse to start without one when live updates are enabled.
- Adapters that emit cell updates without corresponding row-moves on sort-key changes will visibly produce wrong row order until the user re-sorts. This is correct behavior; the bug is in the adapter.
