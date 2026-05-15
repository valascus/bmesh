# Phase 1 — Core Types And InMemoryAdapter

## Goal

Implement the public `@bgrid/core` adapter contract and a fully tested `InMemoryAdapter<TRow>` reference implementation.

By the end of this phase, an adapter author should be able to implement a backend adapter using only `@bgrid/core` types and the shared adapter contract tests. React, DOM rendering, toolbar UI, and grid runtime orchestration remain out of scope.

## Architecture

- Respect ADR-0002: the grid uses a pull-model adapter contract with capability negotiation.
- Respect ADR-0003: patches are server-authoritative; the grid never silently reorders rows in response to live patches.
- Keep `@bgrid/core` framework-agnostic. No DOM, React, browser globals, or CSS.
- Treat `InMemoryAdapter` as the canonical local implementation of the adapter contract, not a special case.
- Make unsupported capabilities explicit. The adapter must fail validation before execution when a query asks for unsupported behavior.
- Keep types serializable where they are part of `Query`, `GridState`, or saved view surfaces.
- Keep multi-grid match types out of core. They belong to `@bgrid/multi-grid` so the core contract stays clean.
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

Implement and export these from `@bgrid/core`:

- `Adapter<TRow>`
- `AdapterCapabilities`
- `GetRowsRequest<TRow>`
- `GetRowsResponse<TRow>`
- `GetRowsResult<TRow>`
- `AdapterResult<T>`
- `Query<TRow>`
- `Range`
- `FilterExpr<TRow>`
- `Predicate<TRow>`
- `Operator`
- `SortClause<TRow>`
- `GroupClause<TRow>`
- `AggregationClause<TRow>`
- `ColumnDef<TRow>` discriminated union
- `Patch<TRow>` discriminated union
- `GridError`
- `GridState<TRow>`
- `Selection<TRow>`
- `RangeSelection<TRow>`
- `Action<TRow>`
- `InMemoryAdapter<TRow>`

Also implement internal helpers where they make the contract testable:

- filter evaluation
- sort comparators
- grouping and aggregation
- offset pagination
- cursor pagination
- CSV export
- patch diffing for `setData`
- query validation against capabilities and column definitions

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

Tests should live beside the modules they verify:

```text
packages/core/src/in-memory-adapter/in-memory-adapter.test.ts
packages/core/src/filtering/evaluate-filter.test.ts
packages/core/src/grouping/aggregate.test.ts
packages/core/src/testing/adapter-contract.test.ts
```

## Type Design

### Adapter Contract

`Adapter<TRow>` must expose:

- `capabilities: AdapterCapabilities`
- `getRows(query: Query<TRow>, ctx: { signal?: AbortSignal }): Promise<GetRowsResult<TRow>>`
- optional `subscribe(observer): () => void`
- optional `exportRows(query, format, ctx): Promise<AdapterResult<Blob | string | Uint8Array>>`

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

Field-backed columns are server-translatable. ValueGetter columns are client-only unless a future adapter explicitly supports them. `InMemoryAdapter` may evaluate ValueGetter columns locally, but query validation must make that distinction visible for remote adapters later.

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

Group rows should be synthetic rows with stable IDs derived from group keys and levels. Avoid leaking arbitrary display formatting into group data. Formatting belongs in the shell.

### Pagination

Support both range modes:

- offset: `{ kind: "offset", offset, limit }`
- cursor: `{ kind: "cursor", cursor?, direction, limit }`

Cursors should be opaque strings. For the in-memory implementation, encode enough state to round-trip deterministically, but do not expose cursor internals as public API.

### Live Updates

Implement `subscribe` and `setData(nextRows)` in `InMemoryAdapter`.

`setData` must emit performance-oriented patches:

- `cell-update` for changed field values when row identity remains stable
- `row-update` only when the changed shape cannot be accurately represented as field-level updates or crosses an explicit documented threshold
- `row-insert` for new row IDs
- `row-delete` for removed row IDs
- `row-move` when the current sorted/filtered view changes order

Structural patches must preserve order. For stable row IDs, the in-memory diff should be O(rows * declared field columns) and should avoid row-wide updates when a minimal field-level patch is practical. The grid runtime will still coalesce cell updates later, but the adapter should not throw away useful cell granularity up front.

### CSV Export

Implement `exportRows(query, "csv")` returning a CSV string.

Rules:

- use current query filtering and sorting
- respect column order from the adapter's column definitions
- skip `actions` columns
- escape quotes, commas, CRLF, and LF correctly
- render nullish values as empty fields
- keep formatting minimal; richer formatting belongs to export packages later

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
2. Implement `RangeSelection<TRow>` and `FocusedCell` if needed by `GridState`.
3. Implement `Action<TRow>`.
4. Implement `GridState<TRow>` as a versioned JSON snapshot type.
5. Add compile-focused tests to ensure examples from `CONTEXT.md` type-check, excluding `Match` and `MatchSet`, which are introduced by `@bgrid/multi-grid`.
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

- Public core types compile under strict TypeScript settings.
- `InMemoryAdapter` implements the same contract future remote adapters will implement.
- Adapter contract tests pass against `InMemoryAdapter`.
- Unit tests cover all supported filter operators.
- Unit tests cover stable multi-sort and null behavior.
- Unit tests cover grouping and aggregations.
- Unit tests cover offset and cursor pagination.
- Unit tests cover capability validation failures.
- Unit tests cover `subscribe` and `setData` patch sequences, including cell-granular patching for stable row IDs.
- CSV export returns valid CSV for filtered and sorted data.
- `bun run test:coverage` reports greater than 90% coverage for `src/in-memory-adapter`.
- No DOM or React dependency is introduced into `@bgrid/core`.

## Risks And Mitigations

- **Type surface grows too broad:** Keep UI concepts out of `Query`. Put grid UI state only in `GridState`.
- **Remote adapters inherit in-memory assumptions:** Keep ValueGetter evaluation local-only and mark server-translatable fields clearly.
- **Cursor behavior leaks internals:** Treat cursor strings as opaque in tests; only assert navigation semantics.
- **Patch diffing becomes too expensive:** Require practical minimality for stable row IDs and declared field columns, but do not implement arbitrary edit-distance optimization across whole datasets.
- **Grouping shape conflicts with later React rendering:** Keep group row data semantic and unformatted. React shell decides display.
- **CSV export scope ambiguity:** Phase 1 adapter export applies a query and returns CSV. Grid-level export scopes are refined in Phase 15.
