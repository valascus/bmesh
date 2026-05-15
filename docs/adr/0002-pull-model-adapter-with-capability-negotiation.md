# Pull-model adapter contract with capability negotiation

The grid owns all view state (filter, sort, group, selection, expanded groups, columns). The adapter is invoked via `getRows(query, { signal }) → Promise<GetRowsResult<TRow>>`, where a successful result wraps `{ rows, totalCount?, nextCursor?, prevCursor? }` and a failed result wraps a typed `GridError`. Query carries a `Range` that is either `{offset, limit}` or `{cursor, direction, limit}` — pagination mode is per-adapter, declared in `capabilities.pagination`. Filters are tree-shaped `and`/`or`/`not`/`predicate` expressions; columns are type-discriminated (`number`/`string`/`date`/`currency`/`boolean`/`enum`/`custom`). Adapters declare what they support — filter operators, random access, totalCount precision, grouping, aggregations, live updates — and the UI degrades honestly, hiding controls the adapter cannot honor. Errors are typed (`network` / `adapter` / `validation` / `aborted` / `unknown`) and reduced into the grid's state machine rather than thrown through UI code.

We picked this over a push model (reactive store as the source of truth) because pull matches every common backend shape (REST, GraphQL, OData, DevExtreme, SQL) and lets us keep view state serializable for saved views and URL sync. Capability negotiation is non-negotiable for finance: an adapter that can only `eq`/`neq` must not show a `between` operator. The "array passthrough" case is not a special path — it's an `InMemoryAdapter` implementing the same contract locally.

## Considered Options

- Push model (adapter as reactive store) — rejected; turns every REST adapter into "fake a stream out of a paginated call," and breaks server-authoritative semantics.
- No capability negotiation, adapters reject unsupported ops at query time — rejected; UI shows controls that silently fail.
- Offset-only pagination — rejected; locks out Relay-style cursor APIs that finance shops actually have.
