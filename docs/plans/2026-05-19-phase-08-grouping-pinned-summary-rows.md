# Phase 8 — Grouping + Pinned Summary Rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add grouped row rendering, group expansion, aggregation display, and pinned summary rows without breaking the fixed-height virtualized grid.

**Architecture:** Core continues to own query state, capability validation, row projection, and serialized grid state. Adapter grouped responses can provide inline children for snappy in-memory expansion, or omit children so the grid issues scoped child queries on expand. React renders a discriminated `RenderRow` union in the virtualized body and separate sticky pinned-row panels outside the body.

**Tech Stack:** TypeScript strict mode, Bun, Vitest, React 19, happy-dom, BaseUI menu primitives, Playwright examples.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0002-pull-model-adapter-with-capability-negotiation.md`
- `docs/adr/0004-renderer-mode-abstraction.md`
- `docs/adr/0007-v1-finance-readiness-and-deferred-features.md`
- `docs/adr/0008-column-ownership-schema-vs-view.md`
- `docs/plans/2026-05-18-phase-07-filtering-ui.md`
- `packages/core/src/adapter/adapter.ts`
- `packages/core/src/adapter/query.ts`
- `packages/core/src/grouping/group-rows.ts`
- `packages/core/src/grid/create-grid.ts`
- `packages/core/src/grid/grid-state.ts`
- `packages/core/src/grid/grid-snapshot.ts`
- `packages/core/src/grid/row-cache.ts`
- `packages/core/src/in-memory-adapter/in-memory-adapter.ts`
- `packages/react/src/components/row-pool.tsx`
- `packages/react/src/components/viewport.tsx`
- `packages/base-ui/src/column-menu.tsx`

## Scope Commitments

- Grouping uses a hybrid contract:
  - `GroupRow.children` may contain inline child groups or inline leaf rows.
  - If an expanded group has no inline children, core issues a child query scoped by the group path.
- `GridSnapshot.rows` becomes `readonly RenderRow<TRow>[]` for the virtualized body.
- Pinned rows are stored separately on the snapshot as sticky panels: `pinnedTop` and `pinnedBottom`.
- `GridState.version` becomes `3` and persists `aggregations`.
- Aggregations are programmatic-only in Phase 8.
- BaseUI gets only column-menu grouping entries: "Group by [column]" and "Ungroup [column]".
- Full aggregation picker UI, group panel, group-level drag reorder, expand-all, and collapse-all are deferred.
- Grouped-query adapter mismatches are validation errors, not silent flat rendering. If `groupBy` is non-empty and the adapter returns `kind: "flat"`, core preserves last-good data and emits/records a typed validation failure.
- Adapter-supplied pinned rows are dropped with a warning when `capabilities.pinnedRows === false`. App-static pinned rows are always allowed.

## Public Core Shapes

Update `packages/core/src/grouping/group-rows.ts`:

```ts
export type GroupChildren<TRow> =
  | { kind: "groups"; groups: readonly GroupRow<TRow>[] }
  | { kind: "rows"; rows: readonly TRow[] };

export interface GroupScopePart<TRow> {
  field: keyof TRow & string;
  key: unknown;
}

export interface GroupRow<TRow> {
  kind: "group";
  id: string;
  level: number;
  field: keyof TRow & string;
  key: unknown;
  path: readonly GroupScopePart<TRow>[];
  rowCount: number;
  aggregations: AggregationResult;
  children?: GroupChildren<TRow>;
}
```

Create `packages/core/src/grid/render-row.ts`:

```ts
import type { GroupRow } from "../grouping/group-rows";

export type DataRenderRow<TRow> = {
  kind: "data";
  rowId: string;
  row: TRow;
};

export type GroupRenderRow<TRow> = {
  kind: "group";
  rowId: string;
  group: GroupRow<TRow>;
  expanded: boolean;
};

export type RenderRow<TRow> = DataRenderRow<TRow> | GroupRenderRow<TRow>;

export type RenderRowHeightGetter<TRow> = (row: RenderRow<TRow>) => number;
```

Update `packages/core/src/grid/grid-snapshot.ts`:

```ts
export interface GridSnapshot<TRow> {
  rows: readonly RenderRow<TRow>[];
  rowsStartIndex: number;
  rowIdByIndex: readonly string[];
  pinnedTop: readonly TRow[];
  pinnedBottom: readonly TRow[];
  // existing fields remain
}
```

Update `packages/core/src/grid/grid-state.ts`:

```ts
export interface GridState<TRow> {
  version: 3;
  columns: {
    order: readonly string[];
    widths: Record<string, number>;
    hidden: readonly string[];
    pinned: Record<string, "start" | "end">;
  };
  sort: Query<TRow>["sort"];
  filter?: Query<TRow>["filter"];
  columnFilters?: ColumnFiltersState;
  groupBy?: Query<TRow>["groupBy"];
  aggregations?: Query<TRow>["aggregations"];
  expandedGroups: readonly string[];
  expandedDetail: readonly string[];
  selection: GridStateSelection<TRow>;
}
```

Add `GridApi` methods:

```ts
setGroupBy(groupBy?: readonly GroupClause<TRow>[]): AdapterResult<void>;
setAggregations(aggregations?: readonly AggregationClause<TRow>[]): AdapterResult<void>;
toggleGroup(groupId: string): AdapterResult<void>;
setGroupExpansion(expanded: readonly string[]): AdapterResult<void>;
getRenderRow(rowId: string): RenderRow<TRow> | undefined;
```

`getRow(rowId)` remains data-row-only. `getRenderRow(rowId)` is introduced with Task 6, after the `RenderRow` projection exists; it is intentionally not part of the Task 5 API-only work.

## File Structure

Core:

- Create: `packages/core/src/grid/render-row.ts`
- Create: `packages/core/src/grid/render-row.test.ts`
- Create: `packages/core/src/grid/group-scope.ts`
- Create: `packages/core/src/grid/group-scope.test.ts`
- Create: `packages/core/src/grid/group-validation.ts`
- Create: `packages/core/src/grid/group-validation.test.ts`
- Modify: `packages/core/src/adapter/adapter.ts`
- Modify: `packages/core/src/adapter/query.ts`
- Modify: `packages/core/src/grouping/group-rows.ts`
- Modify: `packages/core/src/grouping/aggregate.test.ts`
- Modify: `packages/core/src/in-memory-adapter/in-memory-adapter.ts`
- Modify: `packages/core/src/in-memory-adapter/in-memory-adapter.test.ts`
- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/grid-state.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/core/src/grid/create-grid.integration.test.ts`
- Modify: `packages/core/src/grid/create-grid.lifecycle.test.ts`
- Modify: `packages/core/src/grid/create-grid.patches.test.ts`
- Modify: `packages/core/src/grid/row-cache.ts`
- Modify: `packages/core/src/grid/viewport.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/core/src/selection/selection.test.ts`

React:

- Create: `packages/react/src/components/group-row.tsx`
- Create: `packages/react/src/components/group-row.test.tsx`
- Create: `packages/react/src/components/pinned-row-panel.tsx`
- Create: `packages/react/src/components/pinned-row-panel.test.tsx`
- Modify: `packages/react/src/aria/aria-attrs.ts`
- Modify: `packages/react/src/aria/aria-attrs.test.ts`
- Modify: `packages/react/src/components/cell.tsx`
- Modify: `packages/react/src/components/grid-view.tsx`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/components/row-pool.test.tsx`
- Modify: `packages/react/src/components/viewport.tsx`
- Modify: `packages/react/src/interactions/copy-tsv.ts`
- Modify: `packages/react/src/interactions/copy-tsv.test.ts`
- Modify: `packages/react/src/interactions/use-grid-interactions.ts`
- Modify: `packages/react/src/interactions/use-grid-interactions.test.tsx`
- Modify: `packages/react/src/interactions/visible-cell-navigation.ts`
- Modify: `packages/react/src/types/hbfs-grid-props.ts`
- Modify: `packages/react/src/index.ts`
- Modify: `packages/react/src/styles.css`
- Modify: `packages/react/src/styles.css.audit.test.ts`

BaseUI:

- Modify: `packages/base-ui/src/column-menu.tsx`
- Modify: `packages/base-ui/src/column-menu.test.tsx`
- Modify: `packages/base-ui/src/filter-messages.ts`

Examples and docs:

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-grouping.spec.ts`
- Modify: `docs/plans/INDEX.md`

## Implementation Tasks

### Task 1: Upgrade GroupRow Contract

**Files:**

- Modify: `packages/core/src/grouping/group-rows.ts`
- Modify: `packages/core/src/grouping/aggregate.test.ts`
- Modify: `packages/core/src/adapter/adapter.ts`
- Modify: `packages/core/src/index.ts`

- [x] **Step 1: Write failing tests for inline child groups and leaf rows**

Add tests to `packages/core/src/grouping/aggregate.test.ts`:

```ts
it("stores group paths and inline child group rows", () => {
  const groups = groupRows(
    rows,
    [{ field: "desk" }, { field: "currency" }],
    [{ function: "sum", field: "amount", as: "sum" }],
    columns,
  );

  expect(groups[0]).toMatchObject({
    id: 'group:desk:string:"A"',
    path: [{ field: "desk", key: "A" }],
    children: { kind: "groups" },
  });
  expect(groups[0]?.children?.kind).toBe("groups");
  if (groups[0]?.children?.kind !== "groups") throw new Error("expected child groups");
  expect(groups[0].children.groups[0]?.path).toEqual([
    { field: "desk", key: "A" },
    { field: "currency", key: "USD" },
  ]);
});

it("stores inline leaf rows at the deepest grouped level", () => {
  const groups = groupRows(rows, [{ field: "desk" }], [], columns);

  expect(groups[0]?.children?.kind).toBe("rows");
  if (groups[0]?.children?.kind !== "rows") throw new Error("expected leaf rows");
  expect(groups[0].children.rows.map((row) => row.id)).toEqual(["1", "2"]);
});
```

- [x] **Step 2: Run the grouping tests and verify they fail**

Run: `bun test packages/core/src/grouping/aggregate.test.ts`

Expected: FAIL because `GroupRow` has no `path` and `children` is not a discriminated union.

- [x] **Step 3: Implement the new group contract**

In `packages/core/src/grouping/group-rows.ts`, replace `children: readonly GroupRow<TRow>[]` with `children?: GroupChildren<TRow>`, add `path`, and make the deepest level store `{ kind: "rows", rows }`.

- [x] **Step 4: Export the new types**

Update `packages/core/src/index.ts`:

```ts
export { groupRows } from "./grouping/group-rows";
export type { GroupChildren, GroupRow, GroupScopePart } from "./grouping/group-rows";
```

- [x] **Step 5: Run the grouping tests and verify they pass**

Run: `bun test packages/core/src/grouping/aggregate.test.ts`

Expected: PASS.

### Task 2: Add Group Scope Query Helpers

**Files:**

- Create: `packages/core/src/grid/group-scope.ts`
- Create: `packages/core/src/grid/group-scope.test.ts`
- Modify: `packages/core/src/index.ts`

- [x] **Step 1: Write failing tests for scoped child queries**

Create `packages/core/src/grid/group-scope.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { FilterExpr, GroupClause } from "../adapter/query";
import { buildGroupScopeFilter, remainingGroupClauses } from "./group-scope";

interface Row {
  desk: string;
  currency: string;
}

describe("group-scope helpers", () => {
  it("AND-merges the original filter with group path equality predicates", () => {
    const original: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "desk", op: "neq", value: "X" },
    };

    const result = buildGroupScopeFilter<Row>(original, [
      { field: "desk", key: "A" },
      { field: "currency", key: "USD" },
    ]);

    expect(result.ok && result.value).toEqual({
      kind: "and",
      children: [
        original,
        { kind: "predicate", predicate: { field: "desk", op: "eq", value: "A" } },
        { kind: "predicate", predicate: { field: "currency", op: "eq", value: "USD" } },
      ],
    });
  });

  it("returns remaining group clauses after an expanded level", () => {
    const groupBy: readonly GroupClause<Row>[] = [{ field: "desk" }, { field: "currency" }];

    expect(remainingGroupClauses(groupBy, 0)).toEqual([{ field: "currency" }]);
    expect(remainingGroupClauses(groupBy, 1)).toEqual([]);
  });
});
```

- [x] **Step 2: Run tests and verify they fail**

Run: `bun test packages/core/src/grid/group-scope.test.ts`

Expected: FAIL because `group-scope.ts` does not exist.

- [x] **Step 3: Implement helper functions**

Create `packages/core/src/grid/group-scope.ts`:

```ts
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, GroupClause } from "../adapter/query";
import type { GroupScopePart } from "../grouping/group-rows";

export const buildGroupScopeFilter = <TRow>(
  original: FilterExpr<TRow> | undefined,
  path: readonly GroupScopePart<TRow>[],
): AdapterResult<FilterExpr<TRow> | undefined> => {
  const predicates: FilterExpr<TRow>[] = [];
  for (const part of path) {
    if (part.key === undefined) {
      return err(
        gridError(
          "validation",
          `Cannot build a scoped group query for undefined key on field "${String(part.field)}".`,
        ),
      );
    }
    predicates.push({
      kind: "predicate",
      predicate: { field: part.field, op: "eq", value: part.key },
    });
  }
  if (predicates.length === 0) return ok(original);
  if (!original)
    return ok(predicates.length === 1 ? predicates[0] : { kind: "and", children: predicates });
  return ok({ kind: "and", children: [original, ...predicates] });
};

export const remainingGroupClauses = <TRow>(
  groupBy: readonly GroupClause<TRow>[] | undefined,
  expandedLevel: number,
): readonly GroupClause<TRow>[] => (groupBy ?? []).slice(expandedLevel + 1);
```

- [x] **Step 4: Export helper functions**

Update `packages/core/src/index.ts`:

```ts
export { buildGroupScopeFilter, remainingGroupClauses } from "./grid/group-scope";
```

- [x] **Step 5: Run helper tests**

Run: `bun test packages/core/src/grid/group-scope.test.ts`

Expected: PASS.

### Task 3: Migrate Grid State To Version 3

**Files:**

- Modify: `packages/core/src/grid/grid-state.ts`
- Modify: `packages/core/src/grid/grid-state.test.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/index.ts`
- Modify: existing tests that construct persisted state literals

- [x] **Step 1: Write failing migration tests**

Add to `packages/core/src/grid/grid-state.test.ts`:

```ts
it("migrates v2 state to v3 without adding aggregations", () => {
  const migrated = migrateGridState<Row>({
    version: 2,
    columns: { order: ["status"], widths: {}, hidden: [], pinned: {} },
    sort: [],
    expandedGroups: [],
    expandedDetail: [],
    selection: { kind: "explicit", rowIds: [] },
  });

  expect(migrated.version).toBe(3);
  expect(migrated.aggregations).toBeUndefined();
});

it("preserves v3 aggregations", () => {
  const migrated = migrateGridState<Row>({
    version: 3,
    columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
    sort: [],
    groupBy: [{ field: "status" }],
    aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    expandedGroups: [],
    expandedDetail: [],
    selection: { kind: "explicit", rowIds: [] },
  });

  expect(migrated.aggregations).toEqual([{ function: "sum", field: "amount", as: "amountSum" }]);
});
```

- [x] **Step 2: Run migration tests and verify they fail**

Run: `bun test packages/core/src/grid/grid-state.test.ts`

Expected: FAIL because the current state version is `2`.

- [x] **Step 3: Implement `GridStateV3`**

Update `GridState.version` to `3`, add `aggregations`, and define:

```ts
export type GridStateV2<TRow> = Omit<GridState<TRow>, "version" | "aggregations"> & {
  version: 2;
};

export type GridStateV3<TRow> = GridState<TRow>;
export type PersistedGridState<TRow> = GridStateV1<TRow> | GridStateV2<TRow> | GridStateV3<TRow>;
```

`migrateGridState` handles `version: 1` and `version: 2` by returning a v3-shaped state. If a legacy persisted object happens to contain an `aggregations` property, strip it during migration instead of trusting pre-v3 data that could not have been validated by the grid.

- [x] **Step 4: Update state literals**

Update existing tests and examples that construct state with `version: 2` only where they expect current output. Keep explicit v1/v2 fixtures in migration tests.

- [x] **Step 5: Run core state tests**

Run: `bun test packages/core/src/grid/grid-state.test.ts packages/core/src/grid/create-grid.commands.test.ts packages/core/src/grid/create-grid.lifecycle.test.ts`

Expected: PASS.

### Task 4: Add Grouping And Aggregation Validation

**Files:**

- Create: `packages/core/src/grid/group-validation.ts`
- Create: `packages/core/src/grid/group-validation.test.ts`
- Modify: `packages/core/src/grid/create-grid.ts`

- [x] **Step 1: Write failing tests for capability and schema validation**

Create `packages/core/src/grid/group-validation.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { ColumnDef } from "../columns/column-def";
import { validateAggregations, validateGroupBy } from "./group-validation";

interface Row {
  status: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [
  { id: "status", field: "status", type: "string" },
  { id: "amount", field: "amount", type: "number" },
  { id: "actions", type: "actions", actions: [] },
];

describe("group validation", () => {
  it("rejects grouping when the adapter disables grouping", () => {
    const result = validateGroupBy({
      groupBy: [{ field: "status" }],
      columns,
      capabilities: { ...defaultInMemoryCapabilities(), grouping: { enabled: false } },
    });

    expect(result.ok).toBe(false);
  });

  it("rejects aggregation functions outside capabilities", () => {
    const result = validateAggregations({
      aggregations: [{ function: "sum", field: "amount", as: "sum" }],
      columns,
      capabilities: {
        ...defaultInMemoryCapabilities(),
        aggregations: { enabled: true, functions: ["count"] },
      },
    });

    expect(result.ok).toBe(false);
  });
});
```

- [x] **Step 2: Run validation tests and verify they fail**

Run: `bun test packages/core/src/grid/group-validation.test.ts`

Expected: FAIL because validation helpers do not exist.

- [x] **Step 3: Implement validation helpers**

Create helpers that validate:

- `grouping.enabled`
- `grouping.maxDepth`
- group fields exist on field-backed schema columns
- `aggregations.enabled`
- aggregation functions are supported
- non-count aggregations reference field-backed schema columns

- [x] **Step 4: Wire helpers into `createGrid`**

Use the helpers in initial state validation, `applyState`, `setGroupBy`, and `setAggregations`.

- [x] **Step 5: Run validation and command tests**

Run: `bun test packages/core/src/grid/group-validation.test.ts packages/core/src/grid/create-grid.commands.test.ts`

Expected: PASS.

### Task 5: Add Grouping API, Events, And Query State

**Files:**

- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/core/src/index.ts`

- [x] **Step 1: Write failing API tests**

Add tests to `packages/core/src/grid/create-grid.commands.test.ts`:

```ts
it("setGroupBy updates query state and emits groupByChange", async () => {
  const grid = createGrid({ adapter, getRowId });
  const events: unknown[] = [];
  grid.events.groupByChange.subscribe((event) => events.push(event));

  const result = grid.setGroupBy([{ field: "status" }]);

  expect(result.ok).toBe(true);
  expect(grid.getState().groupBy).toEqual([{ field: "status" }]);
  expect(events).toHaveLength(1);
});

it("setAggregations persists aggregation clauses", () => {
  const grid = createGrid({ adapter, getRowId });

  const result = grid.setAggregations([{ function: "sum", field: "amount", as: "amountSum" }]);

  expect(result.ok).toBe(true);
  expect(grid.getState().aggregations).toEqual([
    { function: "sum", field: "amount", as: "amountSum" },
  ]);
});
```

- [x] **Step 2: Run command tests and verify they fail**

Run: `bun test packages/core/src/grid/create-grid.commands.test.ts`

Expected: FAIL because the methods and events do not exist.

- [x] **Step 3: Implement event types and channels**

Add `GroupByChangeEvent`, `AggregationsChangeEvent`, and `GroupExpansionChangeEvent` in `packages/core/src/grid/events.ts`, then expose channels under `gridApi.events`.

- [x] **Step 4: Implement API methods**

In `create-grid.ts`, track `currentViewQuery.groupBy` and `currentViewQuery.aggregations`, include both in `computeViewKey`, `planAndFetch`, `fetchSingleRange`, `applyState`, and `getState`.

- [x] **Step 5: Run command tests**

Run: `bun test packages/core/src/grid/create-grid.commands.test.ts`

Expected: PASS.

### Task 6: Project Grouped Responses Into Render Rows

**Files:**

- Create: `packages/core/src/grid/render-row.ts`
- Create: `packages/core/src/grid/render-row.test.ts`
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/row-cache.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.integration.test.ts`
- Modify: `packages/core/src/grid/create-grid.patches.test.ts`
- Modify: `packages/core/src/index.ts`

- [x] **Step 1: Write failing render projection tests**

Create `packages/core/src/grid/render-row.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { GroupRow } from "../grouping/group-rows";
import { flattenRenderRows } from "./render-row";

interface Row {
  id: string;
  status: string;
}

describe("flattenRenderRows", () => {
  it("renders collapsed groups only", () => {
    const groups: GroupRow<Row>[] = [
      {
        kind: "group",
        id: 'group:status:string:"break"',
        level: 0,
        field: "status",
        key: "break",
        path: [{ field: "status", key: "break" }],
        rowCount: 2,
        aggregations: {},
        children: { kind: "rows", rows: [{ id: "a", status: "break" }] },
      },
    ];

    expect(flattenRenderRows({ groups, expanded: new Set(), getRowId: (row) => row.id })).toEqual([
      { kind: "group", rowId: 'group:status:string:"break"', group: groups[0], expanded: false },
    ]);
  });

  it("renders inline leaf rows when a group is expanded", () => {
    const groups: GroupRow<Row>[] = [
      {
        kind: "group",
        id: 'group:status:string:"break"',
        level: 0,
        field: "status",
        key: "break",
        path: [{ field: "status", key: "break" }],
        rowCount: 1,
        aggregations: {},
        children: { kind: "rows", rows: [{ id: "a", status: "break" }] },
      },
    ];

    expect(
      flattenRenderRows({
        groups,
        expanded: new Set(['group:status:string:"break"']),
        getRowId: (row) => row.id,
      }).map((row) => row.kind),
    ).toEqual(["group", "data"]);
  });
});
```

- [x] **Step 2: Run render-row tests and verify they fail**

Run: `bun test packages/core/src/grid/render-row.test.ts`

Expected: FAIL because `render-row.ts` does not exist.

- [x] **Step 3: Implement render row types and flattening**

`flattenRenderRows` accepts flat rows or grouped rows and returns `RenderRow[]`. It does not include pinned rows.

Add `getRenderRow(rowId): RenderRow<TRow> | undefined` to `GridApi` here, backed by the current render-row projection. Keep `getRow(rowId)` data-row-only.

- [x] **Step 4: Store grouped cache entries**

Extend `RowCacheEntry` to store either flat rows or grouped rows:

```ts
rows?: readonly TRow[];
groups?: readonly GroupRow<TRow>[];
rowIdByIndex?: readonly string[];
```

When `adapter.getRows` returns `kind: "grouped"`, commit `groups` and computed render-row ids.

- [x] **Step 5: Replace Phase 2 grouped-response rejection**

Remove the "Grouped responses are not supported in Phase 2" error path. Add the inverse validation: if `currentViewQuery.groupBy` is non-empty and the response is flat, commit a validation error.

- [x] **Step 6: Run core grid tests**

Run: `bun test packages/core/src/grid/render-row.test.ts packages/core/src/grid/create-grid.integration.test.ts packages/core/src/grid/create-grid.patches.test.ts`

Expected: PASS after updating old rejection tests to the new Phase 8 behavior.

### Task 7: Implement Group Expansion And Child Query Loading

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/render-row.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/core/src/grid/create-grid.integration.test.ts`

- [x] **Step 1: Write failing expansion tests**

Add to `packages/core/src/grid/create-grid.integration.test.ts`:

```ts
it("toggleGroup expands inline children without a new adapter request", async () => {
  const calls: unknown[] = [];
  const original = adapter.getRows.bind(adapter);
  adapter.getRows = (query, ctx) => {
    calls.push(query);
    return original(query, ctx);
  };
  const grid = createGrid({ adapter, getRowId, initialState: groupedState });
  grid.start();
  await flushScheduler();

  const groupId = grid.getSnapshot().rows.find((row) => row.kind === "group")?.rowId;
  expect(groupId).toBeDefined();
  const result = grid.toggleGroup(groupId as string);

  expect(result.ok).toBe(true);
  expect(calls).toHaveLength(1);
  expect(grid.getSnapshot().rows.some((row) => row.kind === "data")).toBe(true);
});
```

- [x] **Step 2: Run expansion tests and verify they fail**

Run: `bun test packages/core/src/grid/create-grid.integration.test.ts`

Expected: FAIL because `toggleGroup` is not implemented.

- [x] **Step 3: Implement expanded group tracking**

Track `expandedGroups` as a `Set<string>` in `create-grid.ts`. `getState()` serializes it. `applyState()` restores and prunes it when `groupBy` changes.

Restored expansion ids are allowed to be pending before the first grouped response loads. `applyState()` and `initialState` must not call `toggleGroup()` or emit validation errors for ids that are not loaded yet. Direct user/API `toggleGroup(groupId)` may return a validation error for an unknown loaded-window id.

- [x] **Step 4: Implement inline expansion**

If the group has `children`, re-project the current cached grouped rows into `RenderRow[]` without issuing a request.

- [x] **Step 5: Implement no-inline child query expansion**

If the group has no `children`, build a child query:

```ts
const childQuery: Query<TRow> = {
  range: { kind: "offset", offset: 0, limit: maxRowsPerRequest },
  sort: currentViewQuery.sort,
  groupBy: remainingGroupClauses(currentViewQuery.groupBy, group.level),
  aggregations: currentViewQuery.aggregations,
};
```

Only assign `filter` after `buildGroupScopeFilter(currentViewQuery.filter, group.path)` returns `ok`. If it returns a validation error, `toggleGroup` returns that error and does not issue a child query.

Cache the child result by full query hash plus parent group id. Re-expanding the same group reuses loaded child rows when present.

Child-query cache entries are scoped data, not top-level responses. Do not merge `pinnedTop` / `pinnedBottom` from child-query responses into global pinned panels. `gridApi.invalidate()` and top-level refetch invalidation clear child caches as well; Phase 13 live-update invalidation must also clear affected child caches. After each successful grouped projection/refetch, prune `expandedGroups` ids that no longer exist and emit `groupExpansionChange` when pruning changes state.

- [x] **Step 6: Run expansion tests**

Run: `bun test packages/core/src/grid/create-grid.integration.test.ts packages/core/src/grid/create-grid.commands.test.ts`

Expected: PASS.

### Task 8: Wire Pinned Rows Through Core

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.integration.test.ts`
- Modify: `packages/core/src/index.ts`

- [x] **Step 1: Write failing pinned-row tests**

Add to `packages/core/src/grid/create-grid.integration.test.ts`:

```ts
it("stores adapter-supplied pinned rows separately from body rows", async () => {
  const grid = createGrid({ adapter: pinnedAdapter, getRowId });
  grid.start();
  await flushScheduler();

  const snapshot = grid.getSnapshot();
  expect(snapshot.pinnedTop.map((row) => row.id)).toEqual(["top"]);
  expect(snapshot.pinnedBottom.map((row) => row.id)).toEqual(["bottom"]);
  expect(snapshot.rows.every((row) => row.kind !== "data" || row.row.id !== "top")).toBe(true);
});

it("drops adapter pinned rows with a warning when capability is disabled", async () => {
  const warnings: unknown[] = [];
  const grid = createGrid({ adapter: pinnedRowsDisabledAdapter, getRowId });
  grid.events.warning.subscribe((event) => warnings.push(event));
  grid.start();
  await flushScheduler();

  expect(grid.getSnapshot().pinnedTop).toEqual([]);
  expect(warnings).toContainEqual(
    expect.objectContaining({ kind: "adapter-pinned-rows-unsupported" }),
  );
});
```

- [x] **Step 2: Run integration tests and verify they fail**

Run: `bun test packages/core/src/grid/create-grid.integration.test.ts`

Expected: FAIL because snapshots do not expose pinned rows.

- [x] **Step 3: Add static pinned row options**

Add to `CreateGridOptions`:

```ts
pinnedTop?: readonly TRow[];
pinnedBottom?: readonly TRow[];
```

- [x] **Step 4: Store pinned rows on snapshots**

Initialize `pinnedTop` and `pinnedBottom` from app-static options. On each top-level, non-scoped adapter response, merge app-static rows with adapter rows:

- top panel order: app-static first, adapter-supplied second.
- bottom panel order: adapter-supplied first, app-static second.

Scoped child-query responses never update global pinned panels. If a child response includes pinned rows, ignore those pinned rows and optionally emit a warning if that helps diagnose adapter misuse.

- [x] **Step 5: Implement warning behavior**

If adapter response includes pinned rows and `capabilities.pinnedRows === false`, drop those adapter rows and emit a warning event. Keep app-static rows.

- [x] **Step 6: Run pinned-row tests**

Run: `bun test packages/core/src/grid/create-grid.integration.test.ts`

Expected: PASS.

### Task 9: Prepare Render Row Height Metrics

**Files:**

- Modify: `packages/core/src/grid/render-row.ts`
- Modify: `packages/core/src/grid/render-row.test.ts`
- Modify: `packages/core/src/grid/viewport.ts`
- Modify: `packages/core/src/grid/viewport.test.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/react/src/components/viewport.tsx`

- [x] **Step 1: Write failing row-metric tests**

Add to `packages/core/src/grid/render-row.test.ts`:

```ts
it("computes fixed-height offsets through row metrics", () => {
  const rows = [
    { kind: "data", rowId: "a", row: { id: "a" } },
    { kind: "group", rowId: "group:a", group: groupRow, expanded: false },
  ] satisfies RenderRow<{ id: string }>[];

  const metrics = computeRenderRowMetrics(rows, () => 32);

  expect(metrics.totalHeight).toBe(64);
  expect(metrics.offsets).toEqual([0, 32]);
  expect(metrics.indexAtOffset(40)).toBe(1);
});
```

- [x] **Step 2: Run row-metric tests and verify they fail**

Run: `bun test packages/core/src/grid/render-row.test.ts packages/core/src/grid/viewport.test.ts`

Expected: FAIL because render-row metrics do not exist.

- [x] **Step 3: Implement fixed-height metrics**

Add to `packages/core/src/grid/render-row.ts`:

```ts
export interface RenderRowMetrics {
  totalHeight: number;
  offsets: readonly number[];
  heights: readonly number[];
  indexAtOffset(offset: number): number;
}

export const computeRenderRowMetrics = <TRow>(
  rows: readonly RenderRow<TRow>[],
  getRowHeight: RenderRowHeightGetter<TRow>,
): RenderRowMetrics => {
  const offsets: number[] = [];
  const heights: number[] = [];
  let totalHeight = 0;
  for (const row of rows) {
    offsets.push(totalHeight);
    const height = getRowHeight(row);
    heights.push(height);
    totalHeight += height;
  }
  return {
    totalHeight,
    offsets,
    heights,
    indexAtOffset(offset) {
      let index = 0;
      for (let i = 0; i < offsets.length; i += 1) {
        if ((offsets[i] ?? 0) <= offset) index = i;
        else break;
      }
      return index;
    },
  };
};
```

- [x] **Step 4: Route viewport extent through metrics**

For Phase 8, `getRowHeight` returns `snapshot.viewport.rowHeight` for every row. `Viewport` uses `metrics.totalHeight` for spacer height, and `RowPool` uses `metrics.offsets[index]` instead of `absoluteIndex * rowHeight`.

- [x] **Step 5: Run row metric and viewport tests**

Run: `bun test packages/core/src/grid/render-row.test.ts packages/core/src/grid/viewport.test.ts packages/react/src/components/viewport.test.tsx packages/react/src/components/row-pool.test.tsx`

Expected: PASS.

### Task 10: Update React For RenderRow And Pinned Panels

**Files:**

- Create: `packages/react/src/components/group-row.tsx`
- Create: `packages/react/src/components/group-row.test.tsx`
- Create: `packages/react/src/components/pinned-row-panel.tsx`
- Create: `packages/react/src/components/pinned-row-panel.test.tsx`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/components/viewport.tsx`
- Modify: `packages/react/src/components/grid-view.tsx`
- Modify: `packages/react/src/components/cell.tsx`
- Modify: `packages/react/src/aria/aria-attrs.ts`
- Modify: `packages/react/src/styles.css`

- [x] **Step 1: Write failing component tests**

Create `packages/react/src/components/group-row.test.tsx`:

```tsx
it("renders a group row with treegrid expansion attributes", () => {
  render(
    <GroupRow
      rowId='group:status:string:"break"'
      level={0}
      expanded={false}
      label="break"
      rowCount={2}
      aggregations={{ amountSum: 30 }}
      ariaRowIndex={2}
      onToggle={() => undefined}
    />,
  );

  expect(screen.getByRole("row")).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("row")).toHaveAttribute("aria-level", "1");
  expect(screen.getByRole("button", { name: /break/i })).toBeInTheDocument();
});
```

- [x] **Step 2: Run React component tests and verify they fail**

Run: `bun test packages/react/src/components/group-row.test.tsx packages/react/src/components/pinned-row-panel.test.tsx`

Expected: FAIL because the components do not exist.

- [x] **Step 3: Implement group row component**

The group row renders:

- `role="row"`
- `aria-level={group.level + 1}`
- `aria-expanded`
- `data-hbfs-grid-row-id`
- a chevron button in the first visible column
- group label as formatted key text
- aggregate values in matching columns when `aggregation.as` matches a visible column id

- [x] **Step 4: Update row pool discriminated rendering**

`RowPool` switches on `renderRow.kind`:

- `"data"` renders existing `VirtualRow`.
- `"group"` renders `GroupRow`.

Do not call `api.getRow` for group rows.

- [x] **Step 5: Implement pinned row panels**

Render `snapshot.pinnedTop` above the viewport and `snapshot.pinnedBottom` below it. Pinned rows use normal cells but do not receive selection handlers or range selection membership.

Use `.hbfs-grid-pinned-top` / `.hbfs-grid-pinned-bottom` on the panels and `data-hbfs-grid-pinned-position="top|bottom"` for stable tests, matching the existing `data-hbfs-grid-*` selector convention. Pinned rows use `data-hbfs-grid-pinned-row-id`; they intentionally do not expose the generic `data-hbfs-grid-row-id` selector because pinned rows are outside the body row model and do not participate in row focus, selection, or scroll targeting.

- [x] **Step 6: Update ARIA row index accounting**

`aria-rowindex` order is:

1. header row
2. pinned top rows
3. virtualized body rows
4. pinned bottom rows

Indexes are logical, not loaded-count based. Body row indexes use the logical body position (`rowsStartIndex` plus the render-row's logical offset), and pinned-bottom rows start after the logical body total, not after the number of currently loaded rows.

- [x] **Step 7: Run React tests**

Run: `bun test packages/react/src/components/group-row.test.tsx packages/react/src/components/pinned-row-panel.test.tsx packages/react/src/components/row-pool.test.tsx packages/react/src/aria/aria-attrs.test.ts`

Expected: PASS.

### Task 11: Add Keyboard Expand/Collapse And Copy Handling

**Files:**

- Modify: `packages/react/src/interactions/use-grid-interactions.ts`
- Modify: `packages/react/src/interactions/use-grid-interactions.test.tsx`
- Modify: `packages/react/src/interactions/copy-tsv.ts`
- Modify: `packages/react/src/interactions/copy-tsv.test.ts`
- Modify: `packages/react/src/interactions/visible-cell-navigation.ts`

- [x] **Step 1: Write failing keyboard tests**

Add to `packages/react/src/interactions/use-grid-interactions.test.tsx`:

```tsx
it("expands focused group rows with ArrowRight and collapses with ArrowLeft", async () => {
  const user = userEvent.setup();
  render(<GroupedGrid />);

  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("row", { expanded: true })).toBeInTheDocument();

  await user.keyboard("{ArrowLeft}");
  expect(screen.getByRole("row", { expanded: false })).toBeInTheDocument();
});
```

- [x] **Step 2: Run interaction tests and verify they fail**

Run: `bun test packages/react/src/interactions/use-grid-interactions.test.tsx`

Expected: FAIL because group keyboard handling is absent.

- [x] **Step 3: Implement group keyboard behavior**

When the focused row is a group row:

- `ArrowRight` expands the group if collapsed.
- `ArrowLeft` collapses the group if expanded.
- Other navigation continues through existing visible-cell navigation.

- [x] **Step 4: Update copy behavior**

`copy-tsv` skips group rows and pinned rows for Phase 8. If a copied range includes non-data rows, copy only data rows and announce the skipped count through the existing live-announcement path. Do not hard-block a mixed range.

- [x] **Step 5: Run interaction and copy tests**

Run: `bun test packages/react/src/interactions/use-grid-interactions.test.tsx packages/react/src/interactions/copy-tsv.test.ts`

Expected: PASS.

### Task 12: Add Minimal BaseUI Grouping Menu Entries

**Files:**

- Modify: `packages/react/src/types/hbfs-grid-props.ts`
- Modify: `packages/react/src/column-ui/column-actions.ts`
- Modify: `packages/react/src/column-ui/column-actions.test.ts`
- Modify: `packages/react/src/components/header-cell.tsx`
- Modify: `packages/base-ui/src/column-menu.tsx`
- Modify: `packages/base-ui/src/column-menu.test.tsx`
- Modify: `packages/base-ui/src/filter-messages.ts`

- [x] **Step 1: Write failing menu tests**

Add to `packages/base-ui/src/column-menu.test.tsx`:

```tsx
it("shows group-by when grouping is supported and the column is field-backed", async () => {
  render(<HBFSGridColumnMenu context={makeContext({ canGroup: true, grouped: false })} defaultOpen />);

  expect(screen.getByRole("menuitem", { name: "Group by Status" })).toBeInTheDocument();
});

it("hides group-by when grouping is unsupported", () => {
  render(
    <HBFSGridColumnMenu context={makeContext({ canGroup: false, grouped: false })} defaultOpen />,
  );

  expect(screen.queryByRole("menuitem", { name: /Group by/i })).not.toBeInTheDocument();
});
```

- [x] **Step 2: Run BaseUI menu tests and verify they fail**

Run: `bun test packages/base-ui/src/column-menu.test.tsx`

Expected: FAIL because column grouping actions are absent.

- [x] **Step 3: Extend header context**

Add to `ColumnHeaderSlotContext`:

```ts
canGroup: boolean;
grouped: boolean;
actions: {
  groupBy: () => AdapterResult<void>;
  ungroup: () => AdapterResult<void>;
  // existing actions
}
```

- [x] **Step 4: Implement action helpers**

`groupBy` appends the column's field to `current groupBy` if absent. `ungroup` removes it. Expansion clearing belongs in the canonical `setGroupBy()` mutation; the menu helper should not special-case `expandedGroups`.

- [x] **Step 5: Add menu entries and messages**

Message keys:

```ts
"column.groupBy": "Group by {label}";
"column.ungroup": "Ungroup {label}";
```

Hide both entries when `!context.canGroup`. Render one entry based on `context.grouped`.

- [x] **Step 6: Run BaseUI tests**

Run: `bun test packages/react/src/column-ui/column-actions.test.ts packages/base-ui/src/column-menu.test.tsx`

Expected: PASS.

### Task 13: Update Example App And Browser Coverage

**Files:**

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-grouping.spec.ts`
- Modify: `docs/plans/INDEX.md`

- [x] **Step 1: Add a grouped example scenario**

In `apps/examples/src/basic.tsx`, add a hardcoded aggregation:

```ts
api.setAggregations([{ function: "sum", field: "amount", as: "amountSum" }]);
```

Add visible data that demonstrates:

- group rows
- inline expansion
- pinned top summary row
- pinned bottom summary row
- column menu group/ungroup entry

- [x] **Step 2: Write Playwright tests**

Create `apps/examples/tests/hbfs-grid-grouping.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("groups, expands, and renders pinned summary rows", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: /Column menu: Status/i }).click();
  await page.getByRole("menuitem", { name: /Group by Status/i }).click();

  const groupRow = page.locator('[data-hbfs-grid-row-id^="group:"]').first();
  await expect(groupRow).toHaveAttribute("aria-expanded", "false");
  await groupRow.getByRole("button").click();
  await expect(groupRow).toHaveAttribute("aria-expanded", "true");

  await expect(page.locator('[data-hbfs-grid-pinned-position="top"]')).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-pinned-position="bottom"]')).toBeVisible();
});
```

- [x] **Step 3: Run browser tests and verify they fail before implementation**

Run: `bun run test:browser --grep grouping`

Expected before implementation: FAIL because grouping UI is missing.

- [x] **Step 4: Update roadmap index**

Set Phase 8 to plan written after the implementation plan lands. Set impl complete only after all Phase 8 verification passes.

- [x] **Step 5: Run browser tests after implementation**

Run: `bun run test:browser --grep grouping`

Expected after implementation: PASS.

## Final Verification

Run:

```bash
bun run lint
bun run typecheck
bun run test
bun run test:browser --grep grouping
```

Expected:

- `bun run lint`: PASS
- `bun run typecheck`: PASS
- `bun run test`: PASS
- `bun run test:browser --grep grouping`: PASS

## Phase 8 Self-Review Notes

- The plan covers all eight pre-plan decisions with two adjustments:
  - grouped-query flat responses become validation errors instead of silently rendering flat rows.
  - unsupported aggregation response values are not separately dropped because adapter responses do not identify which unsupported function produced each value; pre-flight validation is the enforceable boundary.
- Phase 9 preparation is included through `RenderRow`, `RenderRowHeightGetter`, and cumulative-height-oriented rendering, but measured detail-row height and scroll anchoring remain out of scope.
- Aggregation UI remains out of scope. Aggregations are covered through programmatic `setAggregations` and example code.
