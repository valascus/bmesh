/** Adversarial review of P7 (a). Each test states the behaviour that is wanted; a red one is a bug. */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ComputedColumnRequest, FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import {
  createFetchHarness,
  describeReason,
  flushMicrotasks,
  type FetchHarness,
} from "../fetch/fetch-determinism.harness";
import { Operator } from "../filtering/operators";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { parseDecimal } from "../values/money";
import { querySurface, type QuerySurfaceOptions } from "./query-surface";

interface Row {
  id: string;
  name: string;
  ref: string;
  status: string;
  amount: string;
}
const rows: readonly Row[] = [
  { id: "a", name: "Acme", ref: "X-1", status: "open", amount: "10.10" },
  { id: "b", name: "Bolt", ref: "ACME-2", status: "open", amount: "0.20" },
  { id: "c", name: "Core", ref: "X-3", status: "done", amount: "9.00" },
  { id: "d", name: "Dyn", ref: "X-4", status: "done", amount: "100.00" },
];
const columns: readonly ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string" },
  { id: "ref", field: "ref", type: "string" },
  { id: "status", field: "status", type: "enum", values: ["open", "done"] },
  { id: "amount", field: "amount", type: "currency", currency: "EUR" },
];
const evaluate = (column: ComputedColumnRequest, row: Row): unknown => {
  if (column.expression.startsWith("upper")) return row.name.toUpperCase();
  const factor = BigInt(/\* (\d+)$/.exec(column.expression)?.[1] ?? "1");
  const parsed = parseDecimal(row.amount, 2);
  if (!parsed.ok) throw new Error(`bad amount ${row.amount}`);
  const minor = parsed.value.minor * factor;
  return `${minor / 100n}.${String(minor % 100n).padStart(2, "0")}`;
};
const memory = (schema = columns): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: schema,
    getRowId: (r) => r.id,
    computedColumns: computeColumns(evaluate),
  });
const remote = (
  capabilities: Partial<AdapterCapabilities> = {},
  schema: readonly ColumnDef<Row>[] = columns,
): Adapter<Row> => {
  const inner = memory(schema);
  return {
    capabilities: { ...inner.capabilities, ...capabilities },
    columns: inner.columns,
    getRows: (query, ctx) => inner.getRows(query, ctx),
    exportRows: (request, ctx) => inner.exportRows(request, ctx),
  };
};
type Setup = Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "querySurface">> & {
  surface?: QuerySurfaceOptions<Row>;
};
const setup = async (
  adapter: Adapter<Row> = remote(),
  { surface, ...options }: Setup = {},
): Promise<FetchHarness<Row>> => {
  const h = createFetchHarness<Row>({
    adapter,
    getRowId: (r) => r.id,
    querySurface: querySurface(surface),
    ...options,
  });
  await h.settle();
  h.adapter.resetCalls();
  return h;
};
const is = (field: string, value: string): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field: field as never, op: Operator.Eq, value },
});
const reasons = (h: FetchHarness<Row>) => h.adapter.calls.map((c) => describeReason(c.reason));
const last = (h: FetchHarness<Row>): Query<Row> => h.adapter.calls.at(-1)!.query;
const ids = (h: FetchHarness<Row>) => h.grid.getLoadedRowIds();
const twice: ComputedColumnRequest = {
  id: "twice",
  expression: "amount * 2",
  dataType: "currency",
};
const shout: ComputedColumnRequest = { id: "shout", expression: "upper(name)", dataType: "string" };

const local = async (adapter: InMemoryAdapter<Row>, surface: QuerySurfaceOptions<Row>) => {
  const scheduler = createManualScheduler();
  const grid = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    scheduler,
    querySurface: querySurface(surface),
  });
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) {
      scheduler.tick();
      await flushMicrotasks();
    }
  };
  await settle();
  return { grid, settle };
};

describe("debounce matrix (what happens while a search waits)", () => {
  const cases: [string, (h: FetchHarness<Row>) => unknown, number][] = [
    ["sort", (h) => h.grid.setSort([{ field: "name", direction: "asc" }]), 1],
    ["filter", (h) => h.grid.setFilter(is("status", "open")), 1],
    ["params", (h) => h.grid.setParams({ m: 1 }), 1],
    ["applyState", (h) => h.grid.applyState(h.grid.getState()), 1],
    [
      "applyViewState",
      (h) =>
        h.grid.applyViewState({
          ...h.grid.getViewState(),
          sort: [{ columnId: "name", direction: "desc" }] as never,
        }),
      1,
    ],
    ["getEffectiveFilter", (h) => h.grid.getEffectiveFilter(), 1],
  ];
  for (const [name, act, count] of cases) {
    it(`${name}: ${count} request with the search, and no late one`, async () => {
      const h = await setup();
      h.grid.setSearch("acme");
      act(h);
      await h.settle();
      await h.advance(1000);
      expect(reasons(h)).toHaveLength(count);
      expect(last(h).search?.text).toBe("acme");
    });
  }
  it("refresh: the rows and the last request end on the search", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.refresh();
    await h.settle();
    await h.advance(1000);
    console.log(
      "refresh while waiting:",
      reasons(h),
      h.adapter.calls.map((c) => c.query.search?.text),
    );
    expect(ids(h)).toEqual(["a", "b"]);
  });
  it("stop and start: one request, with the search", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.stop();
    await h.advance(1000);
    expect(reasons(h)).toEqual([]);
    h.grid.start();
    await h.settle();
    await h.advance(1000);
    expect(reasons(h)).toHaveLength(1);
    expect(last(h).search?.text).toBe("acme");
  });
  it("destroy: nothing", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.destroy();
    await h.advance(1000);
    expect(reasons(h)).toEqual([]);
    expect(h.grid.setSearch("acme")).toMatchObject({ ok: false, error: { kind: "lifecycle" } });
    expect(h.grid.setComputedColumns([twice])).toMatchObject({ ok: false });
  });
  it("setAdapter: nothing to the old adapter, one to the new", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    const seen: Query<Row>[] = [];
    const next = remote();
    h.grid.setAdapter({ ...next, getRows: (q, c) => (seen.push(q), next.getRows(q, c)) });
    await h.settle();
    await h.advance(1000);
    expect(reasons(h)).toEqual([]);
    expect(seen.map((q) => q.search?.text)).toEqual(["acme"]);
  });
});

describe("computed columns and requests", () => {
  it("R1 aggregations on a flat grid never fetch rows, also after a computed column was hidden", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    h.grid.setColumnVisibility("shout", false);
    await h.settle();
    h.grid.setAggregations([{ function: "count", as: "n" }]);
    await h.settle();
    expect(reasons(h)).toEqual([]);
  });
  it("R2 a search typed and undone in time asks for nothing, also after a computed column was hidden", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    h.grid.setColumnVisibility("twice", false);
    await h.settle();
    h.grid.setSearch("acme");
    h.grid.setSearch("");
    await h.advance(250);
    expect(reasons(h)).toEqual([]);
  });
  it("R3 a grid whose only searched column was hidden can still be sorted", async () => {
    const h = await setup(remote({}, columns.slice(2)), { surface: { computedColumns: [shout] } });
    h.grid.setSearch("ACME");
    h.grid.flushQuery();
    await h.settle();
    h.grid.setColumnVisibility("shout", false);
    expect(h.grid.setSort([{ field: "amount", direction: "asc" }])).toMatchObject({ ok: true });
  });
  it("R4 a computed column that an aggregation groups by cannot be removed", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [shout] } });
    expect(h.grid.setAggregations([{ function: "count", as: "n", by: "shout" }])).toMatchObject({
      ok: true,
    });
    await h.settle();
    const removed = h.grid.setComputedColumns([]);
    await h.settle();
    expect({ refused: !removed.ok, state: h.grid.getSnapshot().queryState.kind }).toEqual({
      refused: true,
      state: "success",
    });
  });
  it("R5 a new expression replaces the value of the adapter's own computed column", async () => {
    const own = {
      id: "twice",
      type: "currency",
      currency: "EUR",
      source: { kind: "computed", expression: "amount * 2" },
      valueGetter: (r: Row) => evaluate(twice, r),
    } as unknown as ColumnDef<Row>;
    const h = await setup(remote({}, [...columns, own]));
    expect(h.grid.getCellValue("a", "twice")).toBe("20.20");
    expect(h.grid.setComputedColumns([{ ...twice, expression: "amount * 3" }]).ok).toBe(true);
    await h.settle();
    expect(last(h).computedColumns?.[0]?.expression).toBe("amount * 3");
    expect(h.grid.getCellValue("a", "twice")).toBe("30.30");
  });
  it("R6 one row that cannot be computed does not freeze live updates for good", async () => {
    const adapter = memory();
    const { grid, settle } = await local(adapter, { computedColumns: [twice] });
    const change = (amount: string) => rows.map((r) => (r.id === "a" ? { ...r, amount } : r));
    let first: unknown;
    try {
      adapter.setData(change("n/a"));
    } catch (e) {
      first = e;
    }
    await settle();
    let second: unknown;
    try {
      adapter.setData(change("5.00"));
    } catch (e) {
      second = e;
    }
    await settle();
    console.log("R6 first:", String(first), "second:", String(second));
    expect(grid.getCellValue("a", "amount")).toBe("5.00");
  });
  it("R7 rows that are class instances keep their getters", async () => {
    class Item {
      constructor(
        readonly id: string,
        readonly minor: number,
      ) {}
      get label(): string {
        return `L${this.id}`;
      }
    }
    const adapter = new InMemoryAdapter<Item>({
      rows: [new Item("a", 1), new Item("b", 2)],
      columns: [{ id: "label", field: "label", type: "string" }],
      getRowId: (r) => r.id,
      computedColumns: computeColumns((_c, r) => r.minor * 2),
    });
    const h = createFetchHarness<Item>({
      adapter,
      getRowId: (r) => r.id,
      querySurface: querySurface({
        computedColumns: [{ id: "two", expression: "x", dataType: "number" }],
      }),
    });
    await h.settle();
    expect(h.grid.getCellValue("a", "label")).toBe("La");
  });
  it("R8 a changed expression of a filtered column ends an all-matching selection", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice] } });
    h.grid.setFilterSlot("user", is("twice", "20.20"));
    await h.settle();
    expect(ids(h)).toEqual(["a"]);
    h.grid.selectAllMatching();
    h.grid.setComputedColumns([{ ...twice, expression: "amount * 101" }]);
    await h.settle();
    expect(ids(h)).toEqual(["b"]);
    expect(h.grid.getSnapshot().selection.kind).toBe("explicit");
  });
  it("R9 a filter on computed money compares amounts, not text", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice] } });
    h.grid.setFilterSlot("user", {
      kind: "predicate",
      predicate: { field: "twice" as never, op: Operator.Gt, value: "100.00" },
    });
    await h.settle();
    expect(ids(h)).toEqual(["d"]);
  });
  it("R9b the same on a plain money column (is it older than the branch?)", async () => {
    const h = await setup();
    h.grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: "50.00" },
    });
    await h.settle();
    expect(ids(h)).toEqual(["d"]);
  });
  it("R10 an export of the loaded rows has no blank computed column", async () => {
    const h = await setup(remote(), {
      surface: { computedColumns: [twice] },
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: ["twice"], pinned: {} },
        sort: [],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });
    const result = await h.grid.exportData({ format: "csv", scope: "loaded" });
    const lines = result.ok ? String(result.value.content).trim().split(/\r?\n/) : [];
    console.log("R10", lines.slice(0, 2));
    expect(lines[0]?.includes("twice") && lines[1]?.endsWith(",")).toBe(false);
  });
  it("R11 a hidden own computed column with a field and a serverKey is requested when filtered", async () => {
    const own = {
      id: "loudId",
      field: "loud",
      serverKey: "loud_srv",
      type: "string",
      source: { kind: "computed", expression: "upper(name)" },
    } as unknown as ColumnDef<Row>;
    const seen: Query<Row>[] = [];
    const inner = remote({}, [...columns, own]);
    const h = await setup({ ...inner, getRows: (q, c) => (seen.push(q), inner.getRows(q, c)) });
    h.grid.setColumnVisibility("loudId", false);
    h.grid.setFilter(is("loud", "ACME"));
    await h.settle();
    expect(seen.at(-1)?.computedColumns?.map((c) => c.id)).toEqual(["loudId"]);
  });
});

describe("slots", () => {
  it("R12 the same filter again keeps getFilterSlots() and tells no one", async () => {
    const h = await setup();
    h.grid.setFilterSlot("user", is("status", "open"));
    await h.settle();
    const before = h.grid.getFilterSlots();
    let heard = 0;
    h.grid.subscribe(() => (heard += 1));
    h.grid.setFilterSlot("user", is("status", "open"));
    h.grid.setFilterSlot("quick:none", undefined);
    expect({ same: h.grid.getFilterSlots() === before, heard }).toEqual({ same: true, heard: 0 });
  });
  it("R13 validateFilter and setFilterSlot agree", async () => {
    const h = await setup();
    const filters: FilterExpr<Row>[] = [
      { kind: "and", children: [] },
      { kind: "predicate", predicate: { field: "name", op: Operator.Eq } },
      { kind: "predicate", predicate: { field: "status", op: Operator.In, value: "open" } },
    ];
    const answers = filters.map((f) => [
      h.grid.validateFilter(f).ok,
      h.grid.setFilterSlot("user", f).ok,
    ]);
    console.log("R13", JSON.stringify(answers));
    for (const [valid, set] of answers) expect(valid).toBe(set);
  });
  it("R14 an invalid Date in a slot is a validation error, not an exception", async () => {
    const h = await setup();
    const set = () =>
      h.grid.setFilterSlot("user", {
        kind: "predicate",
        predicate: { field: "name", op: Operator.Eq, value: new Date(NaN) },
      });
    expect(set).not.toThrow();
  });
});

describe("selection", () => {
  it("S1 an all-matching scope covers no more rows than the search shows", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    expect(ids(h)).toEqual(["a", "b"]);
    const answer = h.grid.selectAllMatching();
    const { selection } = h.grid.getSnapshot();
    if (!answer.ok || selection.kind !== "all-matching") return; // refused: safe
    // What an app's bulk endpoint does with the scope.
    const { filter } = selection.scope;
    const reached = await memory().getRows({
      range: { kind: "offset", offset: 0, limit: 100 },
      ...(filter ? { filter } : {}),
    });
    expect(
      reached.ok && reached.value.kind === "flat" && reached.value.rows.map((r) => r.id),
    ).toEqual(["a", "b"]);
  });
  it("S2 a saved all-matching selection is not restored into a search", async () => {
    const h = await setup();
    h.grid.selectAllMatching();
    const saved = h.grid.getState();
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    h.grid.applyState(saved);
    expect(h.grid.getSnapshot().selection.kind).toBe("explicit");
  });
  it("S3 the export of an all-matching selection has the search", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.selectAllMatching();
    const result = await h.grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok && String(result.value.content).trim().split(/\r?\n/)).toHaveLength(3);
  });
});
