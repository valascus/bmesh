import { EMPTY_SELECTION_STATE } from "../selection/sel";
import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { Query } from "../adapter/query";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createGrid } from "./create-grid";

interface Row {
  id: string;
  amount: number;
  account: string;
  status: "open" | "closed";
}

const rows: Row[] = [
  { id: "1", amount: 10, account: "Cash", status: "open" },
  { id: "2", amount: 20, account: "Revenue", status: "closed" },
  { id: "3", amount: 30, account: "Cash Reserve", status: "open" },
];

const getRowId = (row: Row): string => row.id;

const makeAdapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "account", field: "account", type: "string" },
      { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
    ],
    getRowId,
  });

const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

const recordQueries = (adapter: InMemoryAdapter<Row>): Query<Row>[] => {
  const queries: Query<Row>[] = [];
  const original = adapter.getRows.bind(adapter);
  adapter.getRows = (query, context) => {
    queries.push(query);
    return original(query, context);
  };
  return queries;
};

describe("createGrid column filters", () => {
  it("setFilter does not change columnFilters", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    grid.setColumnFilter("account", { op: "contains", value: "Cash" });
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    });

    expect(grid.getState().columnFilters).toEqual({
      account: { op: "contains", value: "Cash" },
    });
    grid.destroy();
  });

  it("clearAllColumnFilters does not change the programmatic filter", () => {
    const programmaticFilter = {
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    } as const;
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    grid.setFilter(programmaticFilter);
    grid.setColumnFilter("account", { op: "contains", value: "Cash" });
    grid.clearAllColumnFilters();

    expect(grid.getState().filter).toBe(programmaticFilter);
    expect(grid.getState().columnFilters).toBeUndefined();
    grid.destroy();
  });

  it("sends an AND-merged filter to the adapter query", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const queries = recordQueries(adapter);
    const grid = createGrid({
      adapter,
      getRowId,
      scheduler,
      filterDebounceMs: 0,
    });
    await drain(scheduler);

    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    });
    grid.setColumnFilter("account", { op: "contains", value: "Cash" });
    await drain(scheduler);

    expect(queries.at(-1)?.filter).toEqual({
      kind: "and",
      children: [
        { kind: "predicate", predicate: { field: "amount", op: "gt", value: 5 } },
        { kind: "predicate", predicate: { field: "account", op: "contains", value: "Cash" } },
      ],
    });
    grid.destroy();
  });

  it("deletes the column filter entry for an empty in model", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    grid.setColumnFilter("status", { op: "in", values: [] });

    expect(grid.getState().columnFilters).toBeUndefined();
    expect(grid.getSnapshot().columnFilters).toBeUndefined();
    grid.destroy();
  });

  it("does not emit a snapshot update for an equivalent column filter", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    grid.setColumnFilter("account", { op: "contains", value: "Cash" });
    let notifications = 0;
    const unsubscribe = grid.subscribe(() => {
      notifications += 1;
    });

    grid.setColumnFilter("account", { op: "contains", value: "Cash" });

    expect(notifications).toBe(0);
    unsubscribe();
    grid.destroy();
  });

  // ADR-0011, note of 2026-12-28: a restored state loses a filter that the grid cannot have, by name.
  const withGhost = {
    version: 3,
    columns: { order: ["amount", "account", "status"], widths: {}, hidden: [], pinned: {} },
    sort: undefined,
    columnFilters: { missing: { op: "eq", value: "x" }, account: { op: "eq", value: "Cash" } },
    expandedGroups: [],
    expandedDetail: [],
    selection: EMPTY_SELECTION_STATE,
  } as const;
  const ghostIsNamed = {
    kind: "column-filter-dropped",
    facet: "columnFilters",
    columnId: "missing",
    reason: "missing-column",
    message: 'Column filter for missing column "missing" was dropped.',
  };

  it("names the unknown column filter of a restored apply, and keeps the others", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));

    expect(grid.applyState(withGhost).ok).toBe(true);
    expect(grid.getState().columnFilters).toEqual({ account: { op: "eq", value: "Cash" } });
    expect(warnings).toEqual([ghostIsNamed]);

    const refused = grid.applyState(withGhost, { onUnknownRef: "error" });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.kind).toBe("validation");
      expect(refused.error.message).toContain("columnFilters:missing");
    }
    expect(warnings).toHaveLength(1);
    grid.destroy();
  });

  it("names the unknown column filter of an initialState, and keeps the others", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
      initialState: withGhost,
    });
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));
    grid.start();
    expect(grid.getState().columnFilters).toEqual({ account: { op: "eq", value: "Cash" } });
    expect(warnings).toEqual([ghostIsNamed]);
    grid.destroy();
  });

  it("rejects an unsupported operator passed through the runtime API", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    adapter.capabilities.filtering.operators = ["eq"];
    const queries = recordQueries(adapter);
    const grid = createGrid({
      adapter,
      getRowId,
      scheduler,
      filterDebounceMs: 0,
    });
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));
    await drain(scheduler);

    const result = grid.setColumnFilter("account", { op: "contains", value: "Cash" });
    await drain(scheduler);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
      expect(result.error.message).toBe(
        'Column filter operator "contains" is not supported for column "account". The adapter does not declare "contains" in "capabilities.filtering.operators".',
      );
    }
    expect(grid.getState().columnFilters).toBeUndefined();
    expect(warnings).toEqual([]);
    expect(queries.at(-1)?.filter).toBeUndefined();
    grid.destroy();
  });

  it("rejects runtime column filters for missing columns with a clear error", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    const result = grid.setColumnFilter("missing", { op: "eq", value: "x" });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
      expect(result.error.message).toBe('Column "missing" does not exist.');
    }
    grid.destroy();
  });

  it("drops restored column filters on known view-only columns", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
      columns: [{ id: "actions", type: "actions", actions: [] }],
    });

    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));
    const result = grid.applyState({
      version: 3,
      columns: {
        order: ["amount", "account", "status", "actions"],
        widths: {},
        hidden: [],
        pinned: {},
      },
      sort: undefined,
      columnFilters: { actions: { op: "eq", value: "x" } },
      expandedGroups: [],
      expandedDetail: [],
      selection: EMPTY_SELECTION_STATE,
    });

    expect(result.ok).toBe(true);
    expect(grid.getState().columnFilters).toBeUndefined();
    expect(warnings).toMatchObject([{ facet: "columnFilters", columnId: "actions" }]);
    grid.destroy();
  });

  it("drops unsupported column filters when applying state to a recreated grid", () => {
    const firstAdapter = makeAdapter();
    const firstGrid = createGrid({
      adapter: firstAdapter,
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    firstGrid.setColumnFilter("account", { op: "contains", value: "Cash" });
    const savedState = firstGrid.getState();
    firstGrid.destroy();

    const secondAdapter = new InMemoryAdapter<Row>({
      rows,
      columns: [
        { id: "amount", field: "amount", type: "number" },
        { id: "account", field: "account", type: "string" },
        { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      ],
      getRowId,
      capabilities: {
        ...defaultInMemoryCapabilities(),
        filtering: { enabled: true, operators: ["eq"] },
      },
    });
    const secondGrid = createGrid({
      adapter: secondAdapter,
      getRowId,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const warnings: unknown[] = [];
    secondGrid.events.warning.subscribe((event) => warnings.push(event));

    const result = secondGrid.applyState(savedState);

    expect(result.ok).toBe(true);
    expect(secondGrid.getState().columnFilters).toBeUndefined();
    expect(warnings.at(-1)).toMatchObject({
      kind: "column-filter-dropped",
      columnId: "account",
      reason: "unsupported-operator",
    });
    secondGrid.destroy();
  });
});
