# Phase 1 — Core Types And InMemoryAdapter

## Goal

Implement the public `@hbfs-grid/core` adapter contract and a fully tested `InMemoryAdapter<TRow>` reference implementation.

By the end of this phase, an adapter author should be able to implement a backend adapter using only `@hbfs-grid/core` types and the shared adapter contract tests. React, DOM rendering, toolbar UI, and grid runtime orchestration remain out of scope.

## Architecture

- Respect ADR-0002: the grid uses a pull-model adapter contract with capability negotiation.
- Respect ADR-0003: patches are server-authoritative; the grid never silently reorders rows in response to live patches.
- Keep `@hbfs-grid/core` framework-agnostic. No DOM, React, browser globals, or CSS.
- Treat `InMemoryAdapter` as the canonical local implementation of the adapter contract, not a special case.
- Make unsupported capabilities explicit. The adapter must fail validation before execution when a query asks for unsupported behavior.
- Keep types serializable where they are part of `Query`, `GridState`, or saved view surfaces.
- Keep multi-grid match types out of core. They belong to `@hbfs-grid/multi-grid` so the core contract stays clean.
- Use Vitest for all unit and contract tests.

## Tech Stack

- Package: `packages/core`
- Language: TypeScript strict mode.
- Tests: Vitest.
- Test environment: Node.
- Coverage target: greater than 90% for `src/in-memory-adapter`.

## Required Sub-Skill

If the superpowers workflow is available, use `executing-plans` to implement this file. If it is not available, execute the steps directly and preserve the same TDD and commit discipline.

## Required Reading

- `CONTEXT.md`
- `docs/adr/0002-pull-model-adapter-with-capability-negotiation.md`
- `docs/adr/0003-live-updates-via-mixed-patches-server-authoritative.md`
- `docs/adr/0007-v1-finance-readiness-and-deferred-features.md`
- `docs/plans/2026-05-15-phase-00-bootstrap.md`

## Public API Scope

Implement and export these from `@hbfs-grid/core`:

**Adapter contract**

- `Adapter<TRow>` — exposes `capabilities`, `columns`, `getRows`, optional `subscribe`, optional `exportRows`
- `AdapterCapabilities` plus the sub-types `FilteringCapabilities`, `SortingCapabilities`, `GroupingCapabilities`, `AggregationCapabilities`, `MutationCapabilities`, `PaginationMode`, `TotalCountPrecision`, `AggregationFunction`, `ExportFormat`
- `defaultInMemoryCapabilities` factory
- `GetRowsRequest<TRow>`
- `GetRowsResponse<TRow>` — a `kind`-discriminated union of `FlatGetRowsResponse<TRow>` (rows) and `GroupedGetRowsResponse<TRow>` (groups); shared fields in `GetRowsResponseBase<TRow>`
- `GetRowsResult<TRow>`
- `AdapterResult<T>`, `ok`, `err`
- `GridError`, `GridErrorKind`, `gridError` factory (omits `cause` under `exactOptionalPropertyTypes`)

**Query**

- `Query<TRow>`, `Range`, `OffsetRange`, `CursorRange`
- `FilterExpr<TRow>`, `Predicate<TRow>`
- `SortClause<TRow>`, `GroupClause<TRow>`, `AggregationClause<TRow>`

**Operators**

- `Operator` (string-literal constant object)
- `allOperators`, `validOperatorsByColumnType`, `isOperatorValidForColumnType`

**Columns**

- `ColumnDef<TRow>` discriminated union with `NumberColumnDef`, `StringColumnDef`, `DateColumnDef`, `CurrencyColumnDef`, `BooleanColumnDef`, `EnumColumnDef`, `ActionsColumnDef`, `CustomColumnDef`
- `FieldBackedColumnDef<TRow>`, `Field<TRow>`, `ValueGetter<TRow>`, `ColumnType`
- `getColumnValue` (field wins over `valueGetter` for query semantics), `isFieldBackedColumn`

**Actions**

- `ActionBase`, `RowAction<TRow>`, `BulkAction<TRow>`, `Action<TRow>` (union of the two, discriminated by `scope: "row" | "bulk"`). Row actions receive a row; bulk actions receive a `Selection<TRow>` so an all-matching handler can forward the stored `Query` to a server bulk endpoint.

**Filtering**

- `evaluateFilter`, `validateFilter`

**Grouping & aggregation**

- `groupRows`, `GroupRow<TRow>` (`kind: "group"` synthetic-row discriminator)
- `aggregateRows`, `AggregationResult`, `AggregationValue`

**Live updates**

- `Patch<TRow>` discriminated union: `cell-update`, `row-update`, `row-insert`, `row-delete`, `row-move`
- `PatchObserver<TRow>` with optional `onPatches` and `onInvalidate`

**Selection & grid state**

- `Selection<TRow>` discriminated by `kind: "explicit" | "all-matching"`
- `RangeSelection<TRow>`, `CellRef<TRow>`, `FocusedCell<TRow>` (type alias of `CellRef`)
- `GridState<TRow>`, `GridStateSelection<TRow>` (array-backed serializable mirror)
- `serializeSelection`, `deserializeSelection` for round-tripping `Set`-backed and array-backed shapes

**In-memory adapter**

- `InMemoryAdapter<TRow>`, `InMemoryAdapterOptions<TRow>`, `NullSortPolicy`
- `aggregateInMemoryRows` alias of `aggregateRows`

Internal helpers backing the contract:

- filter evaluation and validation
- sort comparators with configurable null-sort policy
- grouping with typed group-key encoding that disambiguates `null`, `undefined`, `NaN`, and `Date` keys
- offset and cursor pagination (cursor opaque via base64-encoded JSON)
- CSV export with formula-injection prefixing
- patch diffing for `setData` with `Date`-tolerant cell equality
- query validation against capabilities and column definitions
- shared adapter contract suite reusable by future adapters

## File Layout

```text
packages/core/src/
├── index.ts
├── adapter/
│   ├── adapter.ts
│   ├── capabilities.ts
│   ├── errors.ts
│   └── query.ts
├── columns/
│   └── column-def.ts
├── filtering/
│   ├── evaluate-filter.ts
│   └── operators.ts
├── grouping/
│   ├── aggregate.ts
│   └── group-rows.ts
├── in-memory-adapter/
│   ├── in-memory-adapter.ts
│   ├── cursor.ts
│   ├── diff-rows.ts
│   └── export-csv.ts
├── selection/
│   └── selection.ts
├── live/
│   └── patch.ts
└── testing/
    └── adapter-contract.ts
```

Tests live beside the modules they verify:

```text
packages/core/src/adapter/errors.test.ts
packages/core/src/columns/column-def.test.ts
packages/core/src/filtering/evaluate-filter.test.ts
packages/core/src/grouping/aggregate.test.ts
packages/core/src/in-memory-adapter/in-memory-adapter.test.ts
packages/core/src/selection/selection.test.ts
packages/core/src/testing/adapter-contract.test.ts
```

The Phase 0 `smoke.test.ts` is removed as part of step 1.

## Type Design

### Adapter Contract

`Adapter<TRow>` must expose:

- `capabilities: AdapterCapabilities`
- `columns: readonly ColumnDef<TRow>[]` — required so adapter-side concerns that need schema (CSV export, validation) work uniformly across local and remote adapters
- `getRows(query: Query<TRow>, ctx?: { signal?: AbortSignal }): Promise<GetRowsResult<TRow>>`
- optional `subscribe(observer): () => void`
- optional `exportRows(query, format, ctx?): Promise<AdapterResult<Blob | string | Uint8Array>>`

`GetRowsResponse<TRow>` is a discriminated union: `{ kind: "flat", rows }` or `{ kind: "grouped", groups }`. Grouped queries always return groups; flat queries always return rows. This removes the per-row `__synthetic` check consumers would otherwise have to do on every iteration and lets later phases attach group-only fields (e.g. `totalGroupCount`) without polluting flat responses.

Use `AbortSignal` in the type surface even though `InMemoryAdapter` will usually resolve synchronously. The contract needs to match future REST and DevExtreme adapters.

Adapter methods return typed result unions instead of throwing for expected operational failures. This preserves the ADR-0002 intent: validation, network, adapter, and abort failures are reduced into grid state rather than escaping into React event handlers or creating unhandled promise rejections. Programmer errors may still throw during development, but adapter-facing failures should be represented as `GridError`.

### Capabilities

Capabilities should cover at least:

- pagination mode: `offset` or `cursor`
- filter operators by column type
- sort support
- grouping support
- aggregation functions
- total count precision: `exact`, `approximate`, or `none`
- dotted paths support
- live updates support
- mutation support slots reserved for deferred editing
- pinned summary rows support
- export formats
- select-all-across-pages support

Prefer structured capabilities over boolean sprawl. For example, use an object for filtering capability instead of many `supportsFilterX` fields.

### Query

`Query<TRow>` must include:

- `range: Range`
- optional `filter: FilterExpr<TRow>`
- optional `sort: SortClause<TRow>[]`
- optional `groupBy: GroupClause<TRow>[]`
- optional `aggregations: AggregationClause<TRow>[]`

Do not include UI-only concepts like selected rows, focused cell, column menus, or viewport state.

### Columns

`ColumnDef<TRow>` must be a discriminated union using `type`:

- `number`
- `string`
- `date`
- `currency`
- `boolean`
- `enum`
- `actions`
- `custom`

Field-backed columns are server-translatable. ValueGetter columns are client-only unless a future adapter explicitly supports them.

**Query semantics rule:** when a column declares both `field` and `valueGetter`, the field wins for filter/sort/group/aggregate. `getColumnValue` enforces this — it returns `row[column.field]` first and only consults `valueGetter` for non-field-backed columns. This keeps `InMemoryAdapter` results consistent with what a future remote adapter (which only sees `field`) will produce. The valueGetter remains for display/rendering purposes; downstream packages may introduce a separate `getColumnDisplayValue` if needed.

### Actions

`Action<TRow>` is a discriminated union by `scope`:

- `RowAction<TRow>` — `scope: "row"`, `onClick: (row: TRow) => void | Promise<void>`. Surfaced by `ActionsColumnDef` (which only accepts `RowAction`) or a row-level context menu.
- `BulkAction<TRow>` — `scope: "bulk"`, `onClick: (selection: Selection<TRow>) => void | Promise<void>`. Receives either kind of `Selection`; an all-matching handler reads `selection.query` and forwards it to a bulk endpoint instead of iterating row IDs.

Both share `ActionBase` (`id`, `label`, `icon?`, `tone?`, `requiresConfirm?`).

### Errors

`GridError` should be typed:

- `network`
- `adapter`
- `validation`
- `aborted`
- `unknown`

In Phase 1, most failures are validation or adapter errors. Network becomes meaningful in later adapters. The adapter contract should return these as `{ ok: false, error: GridError }`; Phase 2 will reduce that result into the grid state machine.

### Operators

Use an enum-like constant object plus a string-literal type:

```ts
export const Operator = {
  Eq: "eq",
  Neq: "neq",
  Gt: "gt",
  Gte: "gte",
  Lt: "lt",
  Lte: "lte",
  Between: "between",
  In: "in",
  NotIn: "notIn",
  Contains: "contains",
  StartsWith: "startsWith",
  EndsWith: "endsWith",
  IsNull: "isNull",
  IsNotNull: "isNotNull",
} as const;

export type Operator = (typeof Operator)[keyof typeof Operator];
```

This gives enum-style usage (`Operator.Eq`) without emitted enum machinery, without `const enum` build-tool constraints, and with clean serialized query values.

## InMemoryAdapter Behavior

### Construction

The adapter should accept:

- initial rows
- column definitions
- `getRowId(row) => string`
- optional capabilities override
- optional pagination mode
- optional null sort policy

It should default to the richest local capabilities that are honest for an in-memory array.

### Filtering

Implement tree-shaped filter expressions:

- `and`
- `or`
- `not`
- `predicate`

Implement operators:

- equality: `eq`, `neq`
- comparison: `gt`, `gte`, `lt`, `lte`
- range: `between`
- set: `in`, `notIn`
- string: `contains`, `startsWith`, `endsWith`
- null checks: `isNull`, `isNotNull`

Operator availability must be the intersection of:

- operator valid for the column type
- operator declared by adapter capabilities

Invalid operator/type combinations must produce a validation error, not a silent empty result.

**Nullish-value semantics (decided in Phase 1):**

- Comparison operators (`gt`/`gte`/`lt`/`lte`/`between`) match nothing when either side is null/undefined — null comparisons evaluate to false, matching SQL three-valued-logic resolution in a `WHERE` clause.
- String operators (`contains`/`startsWith`/`endsWith`) require both sides to be non-null. A nullish predicate value does not match every row. The empty-string case (`value: ""`) still matches every non-null string, matching JS `String.prototype.includes("")` semantics; this is intentional and documented.
- `eq` / `neq` use a normalized comparable that maps `Date` to `getTime()` so semantically equal `Date` instances compare equal across object identities.

### Sorting

Support stable multi-sort with:

- ordered sort clauses
- `asc` and `desc`
- deterministic null placement
- original order as final tie-breaker

Default recommendation: `null` and `undefined` sort last in ascending order and first in descending order. Record this in tests so later adapters can match or document differences.

### Grouping And Aggregations

Support grouping over field-backed columns and aggregate functions:

- `count`
- `sum`
- `avg`
- `min`
- `max`

Group rows are synthetic rows discriminated by `kind: "group"` (consistent with the other tagged unions in core) and carry stable IDs derived from group keys and levels. Avoid leaking arbitrary display formatting into group data. Formatting belongs in the shell.

**Group key encoding:** keys are encoded as `${typeof}:${JSON.stringify(value)}` with explicit branches for `undefined`, `NaN`, and `Date` so that semantically distinct keys (`null` vs the string `"null"`, `undefined` vs `NaN`) do not collide in the synthetic ID. Dates serialize as `date:<ISO>`.

**Aggregation null handling (decided in Phase 1):**

- `count` counts rows regardless of nullness in the targeted field (matches SQL `COUNT(*)` rather than `COUNT(field)`).
- `sum` / `avg` return `null` when every contributing value is null or non-numeric. They do not silently return `0` for an all-null column — that would be a P&L footgun.
- `min` / `max` return `null` when no comparable value exists, otherwise return the original value (preserving `Date` identity).

**Group bucket performance:** the bucketer uses mutating `bucket.push(row)` rather than `[...bucket, row]` to keep grouping O(N) rather than O(N²) for skewed group distributions.

### Pagination

Support both range modes:

- offset: `{ kind: "offset", offset, limit }`
- cursor: `{ kind: "cursor", cursor?, direction, limit }`

Cursors are opaque strings. The in-memory implementation base64-encodes a JSON payload (`{ offset }`) via small `encodeBase64`/`decodeBase64` helpers so a future swap to `Buffer.from(...).toString("base64url")` (or a signed cursor) is a single-file change. Cursor internals are never asserted in tests — only navigation semantics (`next` from start, `next` past end with `nextCursor` undefined, `prev` back to start).

Range validation (mode matches capability, limit ≥ 0, offset ≥ 0) runs before materialization so unsupported ranges fail fast.

### Live Updates

Implement `subscribe` and `setData(nextRows)` in `InMemoryAdapter`.

`setData` must emit performance-oriented patches:

- `cell-update` for changed field values when row identity remains stable
- `row-update` only when the changed shape cannot be accurately represented as field-level updates or crosses an explicit documented threshold
- `row-insert` for new row IDs
- `row-delete` for removed row IDs
- `row-move` when the current sorted/filtered view changes order

Structural patches must preserve order. For stable row IDs, the in-memory diff should be O(rows * declared field columns) and should avoid row-wide updates when a minimal field-level patch is practical. The grid runtime will still coalesce cell updates later, but the adapter should not throw away useful cell granularity up front.

**Cell equality (decided in Phase 1):** the diff uses a `Date`-tolerant comparator (`Date` → `getTime()` before `Object.is`) so re-parsed JSON rows do not produce phantom `cell-update` patches for unchanged timestamps. Plain values continue to use `Object.is`.

**Active-view tracking:** `getRows` remembers the last query's filtered+sorted row-id sequence (the materialized view, not the page). `setData` re-materializes the last flat query and emits view-relative `row-insert`/`row-delete`/`row-move` patches against that sequence; raw structural diffs are filtered out. `#lastQuery` and `#lastViewIds` are updated only after pagination succeeds, so a failed cursor on `getRows` does not corrupt subsequent `setData` tracking. Grouped queries skip view-tracking entirely and emit `onInvalidate("Grouped query changed.")` plus the raw cell patches on `setData`.

**Patch index space:** `row-insert.index`, `row-delete.index`, and `row-move.fromIndex`/`toIndex` refer to the adapter-authoritative materialized view (or raw adapter order before any query is active), documented inline on the `Patch` discriminants.

**`onPatches` + `onInvalidate` co-emission:** when a grouped subscriber exists, `setData` may emit both signals in the same batch. Observers should treat `onInvalidate` as authoritative and discard any accompanying patches; this is a planned `PatchObserver` doc clarification in Phase 2.

### CSV Export

Implement `exportRows(query, "csv")` returning a CSV string.

Rules:

- use current query filtering and sorting
- apply the query range (export is bounded by the query, consistent with `getRows`)
- respect column order from the adapter's column definitions
- skip `actions` columns
- escape quotes, commas, CRLF, and LF correctly
- render nullish values as empty fields
- emit `Date` values as ISO strings
- **prefix formula-like values** (`=`, `+`, `-`, `@`) with a single quote to prevent CSV/formula injection in Excel/LibreOffice — important for finance exports
- keep formatting minimal; richer formatting belongs to export packages later

Format gating is intentional: even if a caller overrides `capabilities.exportFormats` to advertise `"xlsx"`, the Phase 1 adapter returns a `validation` `GridError` because xlsx is not yet implemented. Phase 2+ may filter the override at construction.

Validation and abort handling run before CSV generation so caller-visible failure modes are uniform with `getRows`.

## Implementation Plan

### 1. Replace Phase 0 Smoke With Contract-Oriented Tests

1. Keep Vitest as the runner.
2. Add the first failing type/runtime test for `Adapter` shape and `InMemoryAdapter` construction.
3. Run:

```sh
bun run test -- --run packages/core/src/in-memory-adapter/in-memory-adapter.test.ts
```

4. Commit after the failing test is committed only if the team follows red-commit TDD. Otherwise, keep the failing test local until implementation passes.

### 2. Add Core Query And Capability Types

1. Implement `Range`, `Query`, `AdapterCapabilities`, `GetRowsResponse`, and `Adapter`.
2. Export them from `src/index.ts`.
3. Add compile-focused tests using real generic row types.
4. Run:

```sh
bun run typecheck
bun run test -- --run packages/core/src/adapter
```

5. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add adapter query contract"
```

### 3. Add Column Definitions And Operators

1. Implement `ColumnDef<TRow>` as a discriminated union.
2. Implement `Operator`.
3. Add an operator matrix that maps valid operators per column type.
4. Add tests proving invalid combinations fail validation.
5. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add column and operator types"
```

### 4. Add Filter Evaluation

1. Add tests for each filter node kind.
2. Add tests for every operator against relevant column types.
3. Implement `evaluateFilter`.
4. Implement validation before evaluation.
5. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): evaluate filter expressions"
```

### 5. Add Sort Evaluation

1. Add tests for single sort, multi-sort, stable tie-breaking, and null policy.
2. Implement comparator helpers.
3. Ensure sorting never mutates the source row array.
4. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add stable multi-sort"
```

### 6. Add Aggregation And Grouping

1. Add tests for each aggregation function.
2. Add tests for one-level and multi-level grouping.
3. Implement aggregation helpers.
4. Implement group row generation with stable synthetic IDs.
5. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add grouping and aggregations"
```

### 7. Add Offset Pagination

1. Add tests for offset ranges.
2. Verify `totalCount` is exact for in-memory queries.
3. Implement offset slicing after filtering, sorting, and grouping.
4. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add offset pagination to in-memory adapter"
```

### 8. Add Cursor Pagination

1. Add tests for first page, next page, previous page, and end-of-data behavior.
2. Implement opaque cursor encode/decode helpers.
3. Validate malformed cursors as adapter errors.
4. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add cursor pagination to in-memory adapter"
```

### 9. Add Shared Adapter Contract Tests

1. Create `src/testing/adapter-contract.ts`.
2. The contract suite should accept an adapter factory and test:
   - capability declaration
   - filtering
   - sorting
   - pagination
   - grouping
   - aggregations
   - totalCount behavior
   - abort handling
3. Run the suite against `InMemoryAdapter`.
4. Commit:

```sh
git add packages/core/src/testing packages/core/src/in-memory-adapter
git commit -m "test(core): add adapter contract suite"
```

### 10. Add Patch Types And Subscription

1. Implement `Patch<TRow>` discriminated union.
2. Implement `subscribe` in `InMemoryAdapter`.
3. Implement `setData`.
4. Add tests for insert, delete, single-cell update, multi-cell update, move, and mixed patch ordering.
5. Add performance-shape tests proving a single changed field emits one `cell-update`, not `row-update`, and that unchanged stable rows emit no patch.
6. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add in-memory live patches"
```

### 11. Add CSV Export

1. Add CSV escaping tests.
2. Add tests for filtered, sorted, and paginated export scopes supported by the adapter.
3. Implement `exportRows(query, "csv")`.
4. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add in-memory csv export"
```

### 12. Add Selection, Action, And GridState Types

1. Implement `Selection<TRow>` with explicit and all-matching variants.
2. Implement `RangeSelection<TRow>` and `FocusedCell` as a `CellRef<TRow>` alias.
3. Implement `RowAction<TRow>` / `BulkAction<TRow>` (sharing `ActionBase`) and the `Action<TRow>` union discriminated by `scope`.
4. Implement `GridState<TRow>` as a versioned JSON snapshot type, plus `GridStateSelection<TRow>` (array-backed mirror of `Selection<TRow>`'s `Set`-backed runtime form).
5. Implement `serializeSelection` / `deserializeSelection` so consumers do not hand-roll Set/array conversion.
6. Add tests that exercise the `CONTEXT.md` dialogue — including a bulk action receiving an all-matching selection and reading its stored `Query`. Skip `Match` / `MatchSet` (@hbfs-grid/multi-grid).
7. Commit:

```sh
git add packages/core/src
git commit -m "feat(core): add state selection and action types"
```

### 13. Final API Review

1. Review `src/index.ts` exports.
2. Ensure no internal helper is exported accidentally.
3. Ensure public type names match `CONTEXT.md` exactly.
4. Run:

```sh
bun run lint
bun run typecheck
bun run test
bun run test:coverage
bun run build
```

5. Commit:

```sh
git add packages/core
git commit -m "chore(core): finalize phase 1 api"
```

## Exit Criteria

All Phase 1 exit criteria are met:

- [x] Public core types compile under strict TypeScript settings (`bun run typecheck` clean under `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`).
- [x] `InMemoryAdapter` implements the same contract future remote adapters will implement (`columns` is part of the `Adapter<TRow>` interface).
- [x] Adapter contract tests pass against `InMemoryAdapter` in both `offset` and `cursor` modes, including `prev` cursor navigation.
- [x] Unit tests cover all supported filter operators, including nullish predicate semantics for string operators and date equality.
- [x] Unit tests cover stable multi-sort, null-sort policy, and `Date` sort stability.
- [x] Unit tests cover grouping and aggregations, including `sum`/`avg` over all-null fields and distinct encoding of `null`/`undefined`/`NaN` group keys.
- [x] Unit tests cover offset and cursor pagination, including grouped pagination and malformed/negative-offset cursors.
- [x] Unit tests cover capability validation failures (filtering, sorting, multi-sort, grouping, group depth, aggregation function, aggregation field, range, pagination mode, export format).
- [x] Unit tests cover `subscribe` and `setData` patch sequences, including: one cell change → exactly one `cell-update`; identical input → zero patches; `Date` re-instantiation with same timestamp → zero patches; active-view insert/delete/move when filter membership or sort order changes; grouped subscribers receive `onInvalidate`; unsubscribe stops future emissions.
- [x] CSV export returns valid CSV for filtered, sorted, and paginated data; escapes commas/quotes/CRLF/LF; emits `Date` as ISO; prefixes formula-like values with `'`; skips `actions` columns; supports value-getter custom columns and blanks fieldless customs.
- [x] `bun run test:coverage` reports **97.86 % statements** / 91.75 % branches overall, with `src/in-memory-adapter` at **99.59 % statements** / 97.76 % branches — well over the 90 % target.
- [x] Selection round-trips via `serializeSelection` / `deserializeSelection`; the CONTEXT.md "select-all-across-pages → bulk action receives Query" dialogue type-checks and runs.
- [x] No DOM or React dependency is introduced into `@hbfs-grid/core`.

## Risks And Mitigations

- **Type surface grows too broad:** Keep UI concepts out of `Query`. Put grid UI state only in `GridState`. _Resolved: `Query<TRow>` carries only adapter-facing fields; `GridState<TRow>` is the snapshot type._
- **Remote adapters inherit in-memory assumptions:** Keep ValueGetter evaluation local-only and mark server-translatable fields clearly. _Resolved: `getColumnValue` prefers `field` over `valueGetter`, so `InMemoryAdapter` and a future REST adapter return the same rows for the same query._
- **Cursor behavior leaks internals:** Treat cursor strings as opaque in tests; only assert navigation semantics. _Resolved: base64-wrapped JSON via helpers; tests only assert `nextCursor`/`prevCursor` presence and round-trip._
- **Patch diffing becomes too expensive:** Require practical minimality for stable row IDs and declared field columns, but do not implement arbitrary edit-distance optimization across whole datasets. _Resolved: diff is O(rows × declared field columns); `Date`-tolerant equality prevents phantom patches._
- **Grouping shape conflicts with later React rendering:** Keep group row data semantic and unformatted. React shell decides display. _Resolved: `GroupRow<TRow>` carries `field`, `key`, `level`, `rowCount`, `aggregations`, `children`; no formatted strings._
- **CSV export scope ambiguity:** Phase 1 adapter export applies a query and returns CSV. Grid-level export scopes are refined in Phase 15. _Standing: matches the plan; grid-level "export everything regardless of pagination" is deferred._

## Implementation Notes

The following deviations and decisions emerged during implementation. Document them here so Phase 2+ does not re-litigate.

### Refinements vs the original plan

- **Discriminated `GetRowsResponse`.** Original draft mixed `(TRow | GroupRow<TRow>)[]` in one array. Shipped as `FlatGetRowsResponse<TRow>` / `GroupedGetRowsResponse<TRow>` (with `GetRowsResponseBase<TRow>` shared fields) keyed by `kind`. Consumers branch once at the top of the response, not per row.
- **`Adapter.columns` is part of the contract.** Needed by adapter-side export and uniform validation; remote adapters will populate from their schema endpoint or compile-time column defs.
- **`Action<TRow>` split into `RowAction` + `BulkAction`.** Original `Action<TRow>` only modeled row callbacks. Bulk actions need `Selection<TRow>` (so all-matching handlers can forward `Query` to a server bulk endpoint), so the union is discriminated by `scope`. `ActionsColumnDef` only accepts `RowAction<TRow>`.
- **Selection serialization helpers shipped.** `Selection<TRow>` uses `Set` at runtime; `GridStateSelection<TRow>` uses arrays for serialization. `serializeSelection` / `deserializeSelection` close that gap so consumers do not hand-roll the conversion.
- **`GroupRow` discriminator is `kind: "group"`.** The original draft used `__bgridSynthetic`; switched to `kind` to align with every other tagged union in core (`Patch`, `FilterExpr`, `Range`, `Selection`).
- **`FocusedCell<TRow>` is a type alias of `CellRef<TRow>`.** Originally drafted as an empty `interface ... extends CellRef {}`, which `oxlint` flags and which adds zero type information.
- **`#fieldColumnsByField` cached at construction.** `InMemoryAdapter` builds the field-to-column map once; sort, validation, and aggregation share the cache.
- **View tracking commits after pagination.** `#lastQuery` and `#lastViewIds` are assigned only after `#paginate` succeeds, so a failed cursor on `getRows` does not corrupt subsequent `setData` view-relative patches.

### Semantic decisions pinned by tests

- Null/undefined predicate values do not match for string operators; empty string still matches every non-null string (JS `String.includes("")` semantics, documented in `operators.ts`).
- Comparison operators return false when either operand is null/undefined (SQL three-valued-logic behaviour in a `WHERE` clause).
- `sum`/`avg` return `null` when no contributing value is numeric (not `0`).
- `count` counts rows regardless of nullness — matches `COUNT(*)`.
- `min`/`max` preserve original value identity (notably `Date`).
- Group key encoding distinguishes `null`, `undefined`, `NaN`, and `Date` keys (no collisions).
- CSV escapes formula-leading characters (`=+-@`) with a leading single quote.
- `getColumnValue` prefers `field` over `valueGetter` for query semantics; downstream packages may add a separate display-value path.
- `setData` for an active grouped query emits `onInvalidate("Grouped query changed.")` and may co-emit cell patches — observers treat `onInvalidate` as authoritative.

### Test surface beyond the original enumeration

- `adapter/errors.test.ts` covers the `gridError` cause-omit branch.
- `columns/column-def.test.ts` covers `getColumnValue` for custom + valueGetter and blank custom columns.
- `selection/selection.test.ts` covers explicit and all-matching serialization, optional-range omission, and an end-to-end CONTEXT.md dialogue assertion (bulk action receiving an all-matching selection and reading `.query`).
- The adapter contract suite now exercises `prev`-direction cursor pagination.
- `in-memory-adapter` tests cover: pinned rows + `totalCount: "none"`, grouped pagination, grouped `totalCount: "none"`, Date sort stability, multi-sort/grouping-depth/aggregation-function/aggregation-field validation errors, xlsx-capability-override rejection, formula prefixing, structural-raw-patch filtering on `setData`, and grouped subscriber unsubscribe.

### Forward-looking hooks for Phase 2+

- `PatchObserver` should document that `onInvalidate` takes precedence when co-emitted with `onPatches`.
- `Adapter.exportRows` capability declaration is currently allowed to lie (override `exportFormats` ⇒ runtime `validation` error). Consider filtering the override at construction in Phase 2.
- Pinned-rows arrays (`#pinnedTop` / `#pinnedBottom`) are not defensively copied in the constructor while `#rows` and `columns` are. Align in Phase 2 if pinned arrays gain mutability.
- A `getColumnDisplayValue` companion to `getColumnValue` may be needed once the renderer lands, to keep query-truth and display-truth visibly separate.
- `Date` `min`/`max` aggregation has a code path (preserves `Date` identity) but no dedicated test; the renderer phase should add one when display formatting is wired up.
