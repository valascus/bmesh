/** Reproductions of the P5 review: each test states the intended behaviour and fails today. */
import { describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { FilterExpr } from "../adapter/query";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import { encodePathKey } from "../group-tree/path-key";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { Patch, PatchObserver } from "../live/patch";
import { createManualScheduler } from "../testing/manual-scheduler";
import { toggleGroupSelection } from "./group-selection";
import { materialiseSelection } from "./materialise";
import { Sel } from "./sel";
import { scopedSelection } from "./selection-store";
import { getSelectionSummary } from "./selection-summary";

interface Row {
  id: string;
  amount: string;
  ccy: string;
  side: string;
}
const CCYS = ["GBP", "EUR", "USD", "JPY"];
const makeRows = (n = 400): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `r${i}`,
    amount: `${i}.10`,
    ccy: CCYS[i % 4]!,
    side: i % 2 === 0 ? "bank" : "ledger",
  }));
const eq = (field: keyof Row & string, value: unknown): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field, op: "eq", value },
});
const byCcy = [{ field: "ccy" as const }];
const ccyKey = (value: string) => encodePathKey([{ field: "ccy", value }]);

/** An in-memory server whose rows a test changes, and whose answers a test can hold back. */
const server = (rows: Row[]) => {
  let current = rows;
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: (["id", "amount", "ccy", "side"] as const).map((id) => ({
      id,
      field: id,
      type: "string" as const,
    })),
    getRowId: (r) => r.id,
  });
  const observers: PatchObserver<Row>[] = [];
  const log: string[] = [];
  let held: { op: string; release: () => void }[] = [];
  const holding = new Set<string>();
  /** Reads now and, when held, answers later. */
  const pass = async <T>(op: string, answer: Promise<T>): Promise<T> => {
    log.push(op);
    const value = await answer;
    if (holding.has(op)) {
      await new Promise<void>((release) => void held.push({ op, release }));
    }
    return value;
  };
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows: (q, ctx) =>
      pass(ctx?.reason?.kind === "aux" ? ctx.reason.op : "rows", inner.getRows(q, ctx)),
    exportRows: (r, ctx) => inner.exportRows(r, ctx),
    countSelection: (r) => pass("count-selection", inner.countSelection(r)),
    summariseSelection: (r) => pass("selection-summary", inner.summariseSelection(r)),
    matches: (r) => pass("matches", inner.matches(r)),
    subscribe: (o) => {
      observers.push(o);
      return () => void observers.splice(observers.indexOf(o), 1);
    },
  };
  return {
    adapter,
    inner,
    log,
    hold: (op: string) => void holding.add(op),
    release: (op: string) => {
      holding.delete(op);
      const now = held.filter((h) => h.op === op);
      held = held.filter((h) => h.op !== op);
      for (const h of now) h.release();
    },
    patch: (p: Patch<Row>) => observers.slice().forEach((o) => o.onPatches?.([p])),
    /** Changes a row on the server; no patch is sent. */
    change: (id: string, values: Partial<Row>) => {
      current = current.map((r) => (r.id === id ? { ...r, ...values } : r));
      inner.setData(current);
    },
  };
};

const setup = (
  options: Partial<CreateGridOptions<Row>> = {},
  tweak: (a: Adapter<Row>) => Adapter<Row> = (a) => a,
) => {
  const scheduler = createManualScheduler();
  const s = server(makeRows());
  const grid = createGrid<Row>({
    adapter: tweak(s.adapter),
    getRowId: (r) => r.id,
    scheduler,
    maxRowsPerRequest: 100,
    selection: scopedSelection(),
    ...options,
  });
  const drain = async (rounds = 10): Promise<void> => {
    for (let i = 0; i < rounds; i += 1) {
      scheduler.advance(50);
      scheduler.tick();
      for (let j = 0; j < 12; j += 1) await Promise.resolve();
    }
  };
  return { ...s, grid, drain, scheduler };
};
const groupId = (grid: GridApi<Row>, key: string): string => {
  const row = grid.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === key);
  if (!row) throw new Error(`no group ${key}`);
  return row.rowId;
};
const ids = (grid: GridApi<Row>): string[] => [...grid.getSelection().include.keys()];

describe("P5 review, core", () => {
  it("REVIEW-P5-01 materialise before the groups of ids are known: the group still shows them", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.selectRows(["r8"]); // GBP, not loaded
    await materialiseSelection(t.grid, { limit: 10 });
    await t.drain();
    expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
    expect(Sel.triState(t.grid.getSelection(), ccyKey("GBP"))).toBe("partial");
    // One click ticks the whole group: 100 rows, of which r8 is one.
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"));
    expect(t.grid.getSelectionCount().value).toBe(100);
  });

  it("REVIEW-P5-02 ids restored in a grouped view get their group", async () => {
    const t = setup({
      initialState: { groupBy: byCcy, selection: { kind: "explicit", rowIds: ["r8"] } } as never,
    });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "none");
    expect(ids(t.grid)).toEqual([]);
  });

  it("REVIEW-P5-03 an id selected while other groups are being read gets its group", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.hold("resolve-paths");
    t.grid.selectRows(["r8"]);
    await t.drain();
    t.grid.selectRows(["r12"]); // GBP too
    await t.drain();
    t.release("resolve-paths");
    await t.drain(20);
    expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "none");
    expect(ids(t.grid)).toEqual([]);
  });

  it("REVIEW-P5-04 a late answer about groups does not undo a live move", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.hold("resolve-paths");
    t.grid.selectRows(["r8"]);
    await t.drain();
    const before = { id: "r8", amount: "8.10", ccy: "GBP", side: "bank" };
    t.change("r8", { ccy: "EUR" });
    t.patch({
      kind: "row-update",
      rowId: "r8",
      previousRow: before,
      row: { ...before, ccy: "EUR" },
    } as never);
    await t.drain();
    t.release("resolve-paths");
    await t.drain(20);
    expect(t.grid.getSelection().include.get("r8")).toBe(ccyKey("EUR"));
  });

  it("REVIEW-P5-06 unticking rows of a group without a count lowers an exact count", async () => {
    const groupBy = [{ field: "ccy" as const }, { field: "side" as const }];
    const t = setup({ initialState: { groupBy } as never }, (a) => ({
      ...a,
      // E-67: a server that does not count its groups.
      getRows: async (q, ctx) => {
        const answer = await a.getRows(q, ctx);
        if (!answer.ok || answer.value.kind !== "grouped") return answer;
        const groups = answer.value.groups.map((g) => ({ ...g, rowCount: undefined as never }));
        return { ok: true, value: { ...answer.value, groups } };
      },
    }));
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "bank"));
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.refresh();
    await t.drain(20);
    expect(t.grid.getSelectionCount()).toEqual({ value: 100, precision: "exact" });
    for (const id of ["r0", "r4", "r8"]) t.grid.deselectRows([id]);
    const { value, precision } = t.grid.getSelectionCount();
    expect(precision === "exact" ? value : 97).toBe(97);
  });

  it("REVIEW-P5-07 an unticked row that leaves its group and comes back stays unticked", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.deselectRows(["r0"]);
    expect(t.grid.isRowSelected("r0")).toBe(false);
    const row = (ccy: string) => ({ id: "r0", amount: "0.10", ccy, side: "bank" });
    for (const [from, to] of [
      ["GBP", "EUR"],
      ["EUR", "GBP"],
    ] as const) {
      t.change("r0", { ccy: to });
      t.patch({ kind: "row-update", rowId: "r0", previousRow: row(from), row: row(to) } as never);
      await t.drain();
    }
    expect(t.grid.isRowSelected("r0")).toBe(false);
  });

  it("REVIEW-P5-08 a sum over rows that a refresh did not read again is not called exact", async () => {
    const t = setup({ blockCache: { maxBlocks: 4 } });
    t.grid.setViewport({ height: 200 } as never);
    await t.drain();
    t.grid.selectRows(["r1"]);
    t.grid.setViewport({ scrollTop: 10_000 });
    await t.drain();
    t.change("r1", { amount: "999.10" });
    // No patch is sent: the adapter of a page that refreshes by hand.
    const aggregations = [{ field: "amount" as const, function: "sum" as const, as: "amount" }];
    t.grid.refresh();
    await t.drain(20);
    const summary = await getSelectionSummary(t.grid, { aggregations });
    if (!summary.ok) throw summary.error;
    const { precision, source, byDimension } = summary.value;
    expect({ precision, source, value: byDimension[0]?.value }).toEqual({
      precision: "exact",
      source: "adapter",
      value: "999.10",
    });
  });

  describe("REVIEW-P5-10 hostile saved selections neither throw nor select", () => {
    const cases: Record<string, unknown> = {
      "a string": "all",
      "a number": 7,
      "an unknown kind": { kind: "none", scope: {}, excludedRowIds: [] },
      "an old list without ids": { kind: "explicit" },
      "an old list with numbers": { kind: "explicit", rowIds: [1, null] },
      "an old select-all without a scope": { kind: "all-matching", excludedRowIds: [] },
      "an old select-all without exceptions": { kind: "all-matching", scope: {} },
      "a rule on a field that is not grouped": {
        ...Sel.serialize(Sel.empty({}, ["ccy"])),
        rules: [
          {
            path: encodePathKey([{ field: "side", value: "bank" }]),
            mode: "all",
            count: 3,
            dataVersion: 0,
          },
        ],
      },
      "a rule at the root": {
        ...Sel.serialize(Sel.empty({}, ["ccy"])),
        rules: [{ path: "", mode: "all", count: 3, dataVersion: 0 }],
      },
    };
    for (const [name, selection] of Object.entries(cases)) {
      for (const how of ["initialState", "applyState"] as const) {
        it(`${name} (${how})`, async () => {
          let t: ReturnType<typeof setup>;
          if (how === "initialState") {
            t = setup({ initialState: { groupBy: byCcy, selection } as never });
          } else {
            t = setup({ initialState: { groupBy: byCcy } as never });
            await t.drain();
            t.grid.applyState({ selection } as never, { partial: true });
          }
          await t.drain();
          const rows = await materialiseSelection(t.grid, { limit: 1000 });
          expect(rows).toEqual({ status: "ready", rows: [] });
        });
      }
    }
  });

  it("REVIEW-P5-11 a saved select-all applied under another filter does not select that filter's rows", async () => {
    const t = setup();
    await t.drain();
    t.grid.setFilter(eq("ccy", "GBP"));
    t.grid.selectAllMatching();
    const { selection } = t.grid.getState();
    t.grid.setFilter(undefined);
    expect(t.grid.getSelection().base).toBe("none");
    t.grid.applyState({ selection }, { partial: true });
    await t.drain();
    const { value } = t.grid.getSelectionCount();
    expect([0, 100]).toContain(value);
  });

  it("REVIEW-P5-12 a state saved while a filter is pending does not widen a select-all", async () => {
    const t = setup({ filterDebounceMs: 300 });
    await t.drain();
    t.grid.setFilter(eq("ccy", "GBP"));
    t.grid.selectAllMatching();
    t.grid.setFilter(undefined, { debounce: true });
    const state = t.grid.getState();
    await t.drain(20);
    expect(t.grid.getSelectionCount().value).toBe(0); // the policy (narrow) drops it
    t.grid.applyState(state);
    await t.drain();
    expect([0, 100]).toContain(t.grid.getSelectionCount().value);
  });

  it("REVIEW-P5-13 a select-all is not restored when a filter of its state was dropped", async () => {
    const saved = {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [],
      expandedGroups: [],
      expandedDetail: [],
      columnFilters: { ccy: { op: "between", value: ["A", "F"] } },
      selection: Sel.serialize(Sel.selectAll(Sel.empty({}, []))),
    };
    const t = setup({ initialState: saved as never });
    await t.drain();
    expect(t.grid.getState().columnFilters).toBeUndefined();
    expect(t.grid.getSelectionCount().value).toBe(0);
  });

  it("REVIEW-P5-14 turning the order of the groups around keeps the ticked groups", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.setGroupBy([{ field: "ccy", direction: "desc" }]);
    await t.drain();
    expect(t.grid.getSelection().rules.size).toBe(1);
  });

  it("REVIEW-P5-15 without the option, an export of the selection says why it is empty", async () => {
    const t = setup({ selection: undefined as never });
    await t.drain();
    const result = await t.grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok).toBe(false);
  });

  it("REVIEW-P5-16 without the option, a saved selection is not dropped in silence", async () => {
    const warn = vi.fn();
    const t = setup({ selection: undefined as never });
    t.grid.diagnostics.subscribe((e) => {
      if ("kind" in e && (e as { kind: string }).kind === "option-missing") warn();
    });
    await t.drain();
    const result = t.grid.applyState(
      { selection: { kind: "explicit", rowIds: ["r1"] } },
      { partial: true },
    );
    expect(!result.ok || warn.mock.calls.length > 0).toBe(true);
  });

  it("REVIEW-P5-17 no request is sent after stop", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "EUR"), "all");
    t.hold("resolve-paths");
    t.grid.selectRows(["r8"]);
    await t.drain();
    t.log.length = 0;
    t.grid.stop();
    t.release("resolve-paths");
    await t.drain();
    expect(t.log).toEqual([]);
  });

  it("REVIEW-P5-18 an export of ticked rows holds every ticked row", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0", "r1", "r2"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 3, precision: "exact" });
    const result = await t.grid.exportData({ format: "csv", scope: "selection" });
    if (!result.ok) throw result.error;
    expect(String(result.value.content).trim().split("\n")).toHaveLength(4);
  });

  it("REVIEW-P5-20 unticking a ticked row that moved into a ticked group counts it once", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.selectRows(["r1"]); // EUR
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 101, precision: "exact" });
    const row = (ccy: string) => ({ id: "r1", amount: "1.10", ccy, side: "ledger" });
    t.change("r1", { ccy: "GBP" });
    t.patch({ kind: "row-update", rowId: "r1", previousRow: row("EUR"), row: row("GBP") } as never);
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain(20);
    expect(t.grid.getSelectionCount()).toEqual({ value: 101, precision: "exact" });
    t.grid.deselectRows(["r1"]);
    const { value, precision } = t.grid.getSelectionCount();
    expect(precision === "exact" ? value : 100).toBe(100);
  });

  it("REVIEW-P5-21 an unticked id whose group is still being read follows its group afterwards", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.selectAllMatching();
    t.hold("resolve-paths");
    t.grid.deselectRows(["r8"]);
    await t.drain();
    t.grid.deselectRows(["r12"]); // GBP, not loaded either
    await t.drain();
    t.release("resolve-paths");
    await t.drain(20);
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    expect(Sel.triState(t.grid.getSelection(), ccyKey("GBP"))).toBe("all");
    const rows = await materialiseSelection(t.grid, { limit: 1000 });
    expect(rows.status === "ready" && rows.rows.length).toBe(400);
  });

  it("REVIEW-P5-22 ticking a group keeps the ticked rows that the filter hides", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.selectRows(["r1"]); // EUR, ledger
    await t.drain();
    t.grid.setFilter({ kind: "predicate", predicate: { field: "id", op: "neq", value: "r1" } });
    await t.drain();
    expect(ids(t.grid)).toEqual(["r1"]);
    toggleGroupSelection(t.grid, groupId(t.grid, "EUR"), "all");
    const rows = await materialiseSelection(t.grid, { limit: 1000 });
    expect(rows.status === "ready" && rows.rows.some((r) => r.id === "r1")).toBe(true);
  });
});
