# Pull-model adapter contract with capability negotiation

> **Amended 2026-12-21 by [ADR-0015](0015-fetch-determinism-and-grid-lifecycle.md):** the "Adapter swap: construction-only" decision below is superseded. `GridApi.setAdapter` now swaps the adapter in place (abort in flight, clear cache and selection, keep view state, re-validate columns, one fetch).

The grid owns all view state (filter, sort, group, selection, expanded groups, columns). The adapter is invoked via `getRows(query, { signal }) → Promise<GetRowsResult<TRow>>`, where a successful result wraps `{ rows, totalCount?, nextCursor?, prevCursor? }` and a failed result wraps a typed `GridError`. Query carries a `Range` that is either `{offset, limit}` or `{cursor, direction, limit}` — pagination mode is per-adapter, declared in `capabilities.pagination`. Filters are tree-shaped `and`/`or`/`not`/`predicate` expressions; columns are type-discriminated (`number`/`string`/`date`/`currency`/`boolean`/`enum`/`custom`). Adapters declare what they support — filter operators, random access, totalCount precision, grouping, aggregations, live updates — and the UI degrades honestly, hiding controls the adapter cannot honor. Errors are typed (`network` / `adapter` / `validation` / `aborted` / `unknown` / `lifecycle` — see Phase 2 refinements) and reduced into the grid's state machine rather than thrown through UI code.

We picked this over a push model (reactive store as the source of truth) because pull matches every common backend shape (REST, GraphQL, OData, DevExtreme, SQL) and lets us keep view state serializable for saved views and URL sync. Capability negotiation is non-negotiable for finance: an adapter that can only `eq`/`neq` must not show a `between` operator. The "array passthrough" case is not a special path — it's an `InMemoryAdapter` implementing the same contract locally.

## Considered Options

- Push model (adapter as reactive store) — rejected; turns every REST adapter into "fake a stream out of a paginated call," and breaks server-authoritative semantics.
- No capability negotiation, adapters reject unsupported ops at query time — rejected; UI shows controls that silently fail.
- Offset-only pagination — rejected; locks out Relay-style cursor APIs that finance shops actually have.

## Phase 2 Refinements

The decisions below extend this ADR's pull-model contract with the runtime details the `createGrid` runtime (Phase 2) needs.

### Range planner selection

The planner is selected by the combination of pagination mode and total-count precision, not pagination alone:

- `offset` + `totalCount !== "none"` → random-access planner. Scrollbar represents total extent; arbitrary jump permitted.
- `offset` + `totalCount: "none"` → incremental-window planner. Scrollbar represents the loaded window; load-more semantics.
- `cursor` + any → incremental-window planner.

Since 2026-12-22 both cases use the same block cache (ADR-0016). "Incremental" now only says how long the view is: as long as what was read, growing as the user nears its end.

This prevents the grid from drawing a scrollbar against an extent it cannot honestly claim. An `offset`-paginated REST adapter without a count endpoint correctly falls into incremental-window mode.

### Approximate total clamp-on-reveal

When `totalCount: "approximate"`, the grid renders against `estimatedTotalCount` initially and clamps to `observedTerminalCount` once a query reveals fewer rows than expected. Empty-tail rendering is prohibited.

Since 2026-12-23 the estimate is a hint in the other direction too: when a full page reaches it, the list goes on, one block each time the window gets to its end, until a short or an empty page tells where it ends (D-P3-34 of the phase P3 plan). An adapter promises nothing new: its estimate may be too high or too low.

### Query state machine

Per-range cache entries carry their own `loading | success | error` state. Grid-level `queryState` is synthesized from the current view query and the visible range:

- `idle | loading | success | refreshing | error`
- `refreshing` covers both view-query change (with previous data still rendered) and same-view refetch after invalidate.
- `error` and `refreshing` preserve a `lastGood` snapshot — `viewQueryKey`, the previously rendered range's rows (the last successfully fetched visible range, not the entire logical result set), optional `totalCount`, and `fetchedAt` — so subscribers see a snapshot-consistent view of "what's displayed" and "what failed."

### Transparent aborts

Aborts caused by query supersession are never surfaced as public state — the state machine reflects only the latest issued query. Adapter-returned `GridErrorKind: "aborted"` for the current non-superseded request is treated as cancellation and preserves prior state. The typed `aborted` error still exists at the adapter boundary; it just does not flow into public grid state.

### Refetch and invalidate

`gridApi.refetch()` and `gridApi.invalidate(reason?)` are first-class methods. Adapter `onInvalidate` is routed through the same internal path. When `onInvalidate` arrives in the same scheduler tick as patches, the patches are discarded; invalidate wins and the grid transitions to `refreshing` with `lastGood` preserved.

### Adapter swap

_Superseded by ADR-0015 (in-place `setAdapter`)._ Construction-only in the first design. Adapter identity is fixed for the lifetime of a `GridApi`; to swap adapters, destroy and recreate the grid. A future `setAdapter` may layer on top, but only after the teardown/rebuild dance (abort inflight, clear cache, unsubscribe live, revalidate state, refetch) has been formalised.

### Lifecycle error kind

`GridErrorKind` adds a `"lifecycle"` member for post-destroy API calls. `"aborted"` stays tied to `AbortSignal` cancellation and is not overloaded for grid teardown.

## Note, 2026-12-28

`gridApi.refetch()` is removed: it was `refresh({ mode: "reset" })`. The capabilities `dottedPaths`, `liveUpdates`, `mutations` and `projection` are removed, and `Query.projection` with them: the grid read none of them.

A query is checked against the capabilities, the fields and `groupable` in one place (`query/check-query.ts`), for every way in: a setter returns `validation` and names the capability to declare; a restored state and a swap lose the clause, by name. Nothing is inferred from what an adapter does. `groupable` holds in core with the default that the toolbar had: a column with a field, but no amount and not `custom`. `params` are refused for an adapter with `local`.
