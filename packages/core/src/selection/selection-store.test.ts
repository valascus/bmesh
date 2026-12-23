import { describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { FilterExpr, Query } from "../adapter/query";
import type { DevWarning, FetchDiagnostic } from "../diagnostics/fetch-reason";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { encodePathKey, type GroupKey } from "../group-tree/path-key";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { interactionOf } from "../interaction/open-row";
import type { Patch, PatchObserver } from "../live/patch";
import { createManualScheduler } from "../testing/manual-scheduler";
import { Sel } from "./sel";
import { materialiseSelection } from "./materialise";
import { getSelectionSummary, peekSelectionSummary } from "./selection-summary";
import { scopedSelection } from "./selection-store";
import { toggleGroupSelection } from "./group-selection";
import { setup as setupServer } from "./selection-server.harness";

interface Row {
  id: string;
  amount: string;
  ccy: string;
  side: string;
}

const ROWS = 400;
const makeRows = (): Row[] =>
  Array.from({ length: ROWS }, (_, i) => ({
    id: `r${i}`,
    amount: `${i}.10`,
    ccy: ["GBP", "EUR", "USD", "JPY"][i % 4]!,
    side: i % 2 === 0 ? "bank" : "ledger",
  }));
const eq = (field: keyof Row & string, value: unknown): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field, op: "eq", value },
});

const setup = (
  options: Partial<CreateGridOptions<Row>> = {},
  strip: readonly (keyof Adapter<Row>)[] = [],
) => {
  const scheduler = createManualScheduler();
  const rows = makeRows();
  const adapter = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "id", field: "id", type: "string" },
      { id: "amount", field: "amount", type: "string" },
      { id: "ccy", field: "ccy", type: "string" },
      { id: "side", field: "side", type: "string" },
    ],
    getRowId: (r) => r.id,
  });
  for (const key of strip) (adapter as unknown as Record<string, unknown>)[key] = undefined;
  const queries: Query<Row>[] = [];
  const getRows = adapter.getRows.bind(adapter);
  adapter.getRows = (query, ctx) => {
    queries.push(query);
    return getRows(query, ctx);
  };
  const observers: PatchObserver<Row>[] = [];
  const subscribe = adapter.subscribe.bind(adapter);
  adapter.subscribe = (observer) => {
    observers.push(observer);
    return subscribe(observer);
  };
  const grid = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    scheduler,
    maxRowsPerRequest: 100,
    selection: scopedSelection(),
    ...options,
  });
  const aux: string[] = [];
  let requests = 0;
  grid.diagnostics.subscribe((e) => {
    const f = e as FetchDiagnostic;
    if (f.phase !== "start") return;
    requests += 1;
    if (f.reason.kind === "aux") aux.push(f.reason.op);
  });
  const narrowed: (readonly string[])[] = [];
  const pruned: (readonly string[])[] = [];
  grid.events.selectionNarrowed.subscribe((e) => narrowed.push(e.dropped));
  grid.events.selectionPruned.subscribe((e) => pruned.push(e.ids));
  const drain = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      scheduler.advance(50);
      scheduler.tick();
      for (let j = 0; j < 6; j += 1) await Promise.resolve();
    }
  };
  return {
    grid,
    adapter,
    rows,
    aux,
    queries,
    narrowed,
    pruned,
    drain,
    scheduler,
    patch: (patch: Patch<Row>) => observers.forEach((o) => o.onPatches?.([patch])),
    requests: () => requests,
    selected: () => [...grid.getSelection().include.keys()],
  };
};
const byCcy = [{ field: "ccy" as const }];
const groupId = (grid: ReturnType<typeof setup>["grid"], key: string): string => {
  const row = grid.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === key);
  if (!row) throw new Error(`no group ${key}`);
  return row.rowId;
};

describe("SelectionStore", () => {
  it("T-SL-01 deselecting a non-resident id under select-all excludes only that id", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r399"]);
    expect(t.grid.getSelection().base).toBe("all");
    expect([...t.grid.getSelection().exclude.keys()]).toEqual(["r399"]);
    expect(t.grid.isRowSelected("r0")).toBe(true);
    t.grid.selectRows(["r399"]);
    expect(t.grid.getSelection().exclude.size).toBe(0);
  });

  it("T-SL-05 select-all is O(1) with an exact count and no request", async () => {
    const t = setup();
    await t.drain();
    const before = t.requests();
    t.grid.selectAllMatching();
    expect(t.grid.getSelectionCount()).toEqual({ value: ROWS, precision: "exact" });
    t.grid.deselectRows(["r1"]);
    t.grid.selectRows(["r1"]);
    await t.drain();
    expect(t.requests()).toBe(before);
  });

  it("T-SL-06 a filter change under narrow drops base and exclude ids and keeps include ids", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1", "r2"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    expect(t.selected()).toEqual(["r1", "r2"]);
    expect(t.narrowed).toEqual([]);
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r4"]);
    t.grid.setFilter(eq("ccy", "EUR"));
    expect(t.grid.getSelection().base).toBe("none");
    expect(t.grid.getSelection().exclude.size).toBe(0);
    expect(t.narrowed).toEqual([["base", "ids"]]);
  });

  it("T-SL-07 follow keeps the selection and re-counts it exactly with one count-selection", async () => {
    const t = setup({ selection: scopedSelection({ onQueryChange: "follow" }) });
    await t.drain();
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r0", "r1"]); // r0 GBP, r1 EUR
    t.grid.setFilter(eq("ccy", "GBP"));
    expect(t.grid.getSelection().base).toBe("all");
    expect(t.grid.getSelection().scope.filter).toEqual(eq("ccy", "GBP"));
    expect(t.grid.getSelectionCount().precision).not.toBe("exact");
    await t.drain();
    expect(t.aux).toEqual(["count-selection"]);
    expect(t.grid.getSelectionCount()).toEqual({ value: 99, precision: "exact" });
    // A toggle of a loaded row moves the exact count without another request.
    const heard: unknown[] = [];
    t.grid.events.selectionChange.subscribe(() => heard.push(t.grid.getSelectionCount()));
    t.grid.deselectRows(["r4"]);
    t.grid.deselectRows(["r4"]);
    expect(heard).toEqual([{ value: 98, precision: "exact" }]);
    expect(t.grid.getSelectionCount()).toEqual({ value: 98, precision: "exact" });
    await t.drain();
    expect(t.aux).toEqual(["count-selection"]);
  });

  it("T-SL-07 without countSelection the count stays approximate and nothing is requested", async () => {
    const t = setup({ selection: scopedSelection({ onQueryChange: "follow" }) }, [
      "countSelection",
    ]);
    await t.drain();
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r1"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    expect(t.aux).toEqual([]);
    expect(t.grid.getSelectionCount().precision).toBe("approximate");
  });

  it("T-SL-09 a soft refresh re-reads rule counts: approximate, then exact", async () => {
    const t = setup();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    expect(toggleGroupSelection(t.grid, groupId(t.grid, "GBP")).ok).toBe(true);
    expect(t.grid.getSelectionCount()).toEqual({ value: 100, precision: "exact" });
    // Another user's operation: 10 GBP rows become EUR; no patch reaches the grid.
    const next = makeRows().map((r, i) => (i < 40 && r.ccy === "GBP" ? { ...r, ccy: "EUR" } : r));
    t.adapter.setData(next);
    t.grid.refresh();
    expect(t.grid.getSelectionCount().precision).toBe("approximate");
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 90, precision: "exact" });
  });

  it("T-SL-10 a groupBy change re-paths ids from their snapshots without a request", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1"]);
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r2"]);
    t.grid.setGroupBy(byCcy);
    expect(t.grid.getSelection().base).toBe("all");
    expect(t.grid.getSelection().exclude.get("r2")).toBe("ccy=sUSD/");
    await t.drain();
    expect(t.aux).toEqual([]);
    expect(t.grid.getSelectionCount()).toEqual({ value: ROWS - 1, precision: "exact" });
  });

  it("T-SL-10 ids without a snapshot are resolved with one aux:resolve-paths", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1", "r398", "r399", "gone"]);
    t.grid.setGroupBy(byCcy);
    expect(t.grid.getSnapshot().selectionResolving).toBe(true);
    expect(t.grid.getSelection().include.get("r398")).toBeNull();
    await t.drain();
    expect(t.aux).toEqual(["resolve-paths"]);
    expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
    expect(t.grid.getSelection().include.get("r398")).toBe("ccy=sUSD/");
    expect(t.grid.getSelection().include.get("r399")).toBe("ccy=sJPY/");
    expect(t.grid.getSelectedRows().missingIds).toEqual(["gone"]);
  });

  it("T-SL-11 a delete patch removes the id from include, exclude and selectedRows", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0", "r1"]);
    t.adapter.setData(t.rows.filter((r) => r.id !== "r0"));
    await t.drain();
    expect(t.selected()).toEqual(["r1"]);
    expect(t.grid.getSelectedRows().rows.map((r) => r.id)).toEqual(["r1"]);
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r1"]);
    t.adapter.setData(t.rows.filter((r) => r.id !== "r0" && r.id !== "r1"));
    await t.drain();
    expect(t.grid.getSelection().exclude.size).toBe(0);
  });

  it("T-SL-12 selected rows are kept fresh by fetches and patches and survive eviction", async () => {
    const t = setup({ blockCache: { blockSize: 20, maxBlocks: 6 } });
    await t.drain();
    t.grid.selectRows(["r1"]);
    // A filter without r1: it is not resident any more.
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    expect(t.grid.getRow("r1")).toBeUndefined();
    expect(t.grid.getSelectedRows().rows.map((r) => r.amount)).toEqual(["1.10"]);
    t.adapter.setData(t.rows.map((r) => (r.id === "r1" ? { ...r, amount: "9.99" } : r)));
    t.grid.setFilter(undefined);
    await t.drain();
    expect(t.grid.getSelectedRows().rows.map((r) => r.amount)).toEqual(["9.99"]);
    // A patch replaces the retained row too.
    t.adapter.setData(t.rows.map((r) => (r.id === "r1" ? { ...r, amount: "5.00" } : r)));
    await t.drain();
    expect(t.grid.getSelectedRows().rows.map((r) => r.amount)).toEqual(["5.00"]);
  });

  it("T-SL-26 a reinserted id is unselected, or follows select-all", async () => {
    const t = setup();
    await t.drain();
    const without = t.rows.filter((r) => r.id !== "r0");
    t.grid.selectRows(["r0"]);
    t.adapter.setData(without);
    await t.drain();
    t.adapter.setData(t.rows);
    await t.drain();
    expect(t.grid.isRowSelected("r0")).toBe(false);
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r0"]);
    t.adapter.setData(without);
    await t.drain();
    t.adapter.setData(t.rows);
    await t.drain();
    expect(t.grid.isRowSelected("r0")).toBe(true);
  });

  it("T-SL-29 select-all during a query takes the pending query; the count is not exact yet", async () => {
    const t = setup();
    await t.drain();
    t.grid.setFilter(eq("ccy", "GBP"), { debounce: true });
    t.grid.selectAllMatching();
    expect(t.grid.getSelection().scope.filter).toEqual(eq("ccy", "GBP"));
    expect(t.grid.getSelectionCount().precision).not.toBe("exact");
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 100, precision: "exact" });
  });

  it("T-SL-31 the finance policy clears on a filter change", async () => {
    const t = setup({ selection: scopedSelection(Sel.policies.financePane) });
    await t.drain();
    t.grid.selectRows(["r1"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    expect(t.selected()).toEqual([]);
    expect(t.narrowed).toEqual([["ids"]]);
  });

  it("T-SL-34 a grouping change narrows a selection with group rules to its ticked rows", async () => {
    const t = setup({ selection: scopedSelection(Sel.policies.financePane) });
    t.grid.setGroupBy(byCcy);
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"));
    t.grid.selectRows(["r1"]);
    t.grid.setGroupBy([{ field: "side" }]);
    expect(t.grid.getSelection().rules.size).toBe(0);
    expect(t.selected()).toEqual(["r1"]);
    expect(t.narrowed).toEqual([["rules"]]);
  });

  it("T-SL-30 a click on a partial group follows groupToggleFromPartial", async () => {
    for (const [mode, count] of [
      ["select", 100],
      ["invert-stored", 0],
    ] as const) {
      const t = setup({ selection: scopedSelection({ groupToggleFromPartial: mode }) });
      t.grid.setGroupBy(byCcy);
      await t.drain();
      const gbp = groupId(t.grid, "GBP");
      t.grid.toggleGroup(gbp);
      await t.drain();
      toggleGroupSelection(t.grid, gbp);
      t.grid.deselectRows(["r0"]);
      expect(t.grid.getSelectionCount()).toEqual({ value: 99, precision: "exact" });
      toggleGroupSelection(t.grid, gbp);
      expect(t.grid.getSelectionCount().value).toBe(count);
    }
  });

  it("state round-trips, and states saved with the old model still restore", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r3"]);
    const state = JSON.parse(JSON.stringify(t.grid.getState())) as ReturnType<
      typeof t.grid.getState
    >;
    t.grid.clearSelection();
    expect(t.grid.applyState(state).ok).toBe(true);
    expect(t.grid.isRowSelected("r3")).toBe(false);
    expect(t.grid.isRowSelected("r2")).toBe(true);
    t.grid.applyState({ ...state, selection: { kind: "explicit", rowIds: ["r7"] } });
    expect(t.selected()).toEqual(["r7"]);
  });

  it("setSelection rejects a select-all of another scope and fills in the paths of plain ids", async () => {
    const t = setup();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    const other = Sel.selectAll(Sel.empty<Row>({ filter: eq("ccy", "GBP") }, ["ccy"]));
    expect(t.grid.setSelection(other).ok).toBe(false);
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain();
    expect(t.grid.setSelection(Sel.fromIds(["r0"])).ok).toBe(true);
    expect(t.grid.getSelection().include.get("r0")).toBe("ccy=sGBP/");
  });

  it("selectRows anchors the last row without a second event, and replace keeps a given anchor", async () => {
    const t = setup();
    await t.drain();
    const changes = vi.fn();
    t.grid.events.selectionChange.subscribe(changes);
    t.grid.selectRows(["r1", "r2"]);
    expect(t.grid.getSnapshot().selectionAnchorId).toBe("r2");
    t.grid.selectRows(["r1"]); // already selected: only the anchor moves
    expect(t.grid.getSnapshot().selectionAnchorId).toBe("r1");
    expect(changes).toHaveBeenCalledTimes(1);
    t.grid.selectRows(["r1", "r2", "r3"], { replace: true, anchorId: "r1" });
    expect(t.selected()).toEqual(["r1", "r2", "r3"]);
    expect(t.grid.getSnapshot().selectionAnchorId).toBe("r1");
    t.grid.clearSelection();
    expect(t.grid.getSnapshot().selectionAnchorId).toBeUndefined();
  });

  it("T-SL-11 a delete patch on a grouped view prunes the id too", async () => {
    const t = setup();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    t.grid.selectRows(["r0", "r1"]);
    t.patch({ kind: "row-delete", rowId: "r0", row: t.rows[0]!, index: 0 });
    await t.drain();
    expect(t.selected()).toEqual(["r1"]);
  });

  it("INV-7 an approximate or missing server total never gives an exact count", async () => {
    for (const [totalCount, precision] of [
      ["approximate", "approximate"],
      ["none", "unknown"],
    ] as const) {
      const t = setup();
      (t.adapter as { capabilities: unknown }).capabilities = {
        ...t.adapter.capabilities,
        totalCount,
      };
      const grid = createGrid<Row>({
        adapter: t.adapter,
        getRowId: (r) => r.id,
        scheduler: t.scheduler,
        selection: scopedSelection(),
      });
      await t.drain();
      grid.selectAllMatching();
      expect(grid.getSelectionCount().precision).toBe(precision);
      grid.selectRows(["r1"], { replace: true });
      expect(grid.getSelectionCount()).toEqual({ value: 1, precision: "exact" });
    }
  });

  it("exports a selection with whole groups through selectionFilter, or refuses", async () => {
    const t = setup();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"));
    t.grid.deselectRows(["r0"]);
    const lines = async () => {
      const out = await t.grid.exportData({ format: "csv", scope: "selection" });
      return out.ok ? String(out.value.content).split("\r\n").length - 1 : out.error.kind;
    };
    expect(await lines()).toBe(99);
    t.adapter.capabilities.exportSelectionFilter = false;
    expect(await lines()).toBe("validation");
  });

  it("setSelectionPolicy applies from the next query change", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1"]);
    t.grid.setSelectionPolicy({ onQueryChange: "clear" });
    expect(t.grid.getSelectionPolicy().rangeMode).toBe("toggle-to-target");
    t.grid.setFilter(eq("ccy", "GBP"));
    expect(t.selected()).toEqual([]);
  });

  it("PF-SELECT a toggle publishes one snapshot, keeps the rows' identity and sends nothing", async () => {
    const t = setup();
    await t.drain();
    const publish = vi.fn();
    t.grid.subscribe(publish);
    const { rows } = t.grid.getSnapshot();
    const before = t.requests();
    t.grid.selectRows(["r1"]);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(t.grid.getSnapshot().rows).toBe(rows);
    await t.drain();
    expect(t.requests()).toBe(before);
  });

  it("a grid without a selection model selects nothing and says so", async () => {
    const t = setup({ selection: undefined as never });
    await t.drain();
    t.grid.selectRows(["r1"]);
    expect(t.grid.getSelectionCount()).toEqual({ value: 0, precision: "exact" });
    expect(t.grid.selectAllMatching().ok).toBe(false);
    expect(t.grid.getState().selection.include).toEqual([]);
  });

  it("without a selection model every way to select says so, once per grid", async () => {
    const t = setup({ selection: undefined as never });
    const warnings: DevWarning[] = [];
    t.grid.diagnostics.subscribeWarnings((w) => warnings.push(w));
    await t.drain();
    expect(warnings).toEqual([]);
    t.grid.selectRows(["r1"]);
    t.grid.deselectRows(["r1"]);
    t.grid.clearSelection();
    expect(warnings).toEqual([
      {
        kind: "option-missing",
        option: "selection",
        message: expect.stringContaining("selection: scopedSelection()") as string,
      },
    ]);
    // The functions beside the api return the same message.
    const missing = { ok: false, error: { kind: "validation" } };
    expect(toggleGroupSelection(t.grid, "g")).toMatchObject(missing);
    expect(await getSelectionSummary(t.grid, { aggregations: [] })).toMatchObject(missing);
    const rows = await materialiseSelection(t.grid, { limit: 1 });
    expect(rows).toMatchObject({ status: "error", error: { kind: "validation" } });
  });

  it("swapping the adapter of a grid without selection warns about nothing", async () => {
    const t = setup({ selection: undefined as never });
    const warnings: DevWarning[] = [];
    t.grid.diagnostics.subscribeWarnings((w) => warnings.push(w));
    t.grid.setAdapter(setup().adapter);
    expect(warnings.filter((w) => w.kind === "option-missing")).toEqual([]);
  });

  it("T-SL-35 a live insert makes a select-all count approximate until the server counts", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectAllMatching();
    // Far below the window: nothing on screen is read again.
    const row = { id: "new", amount: "1", ccy: "GBP", side: "bank" };
    t.rows.push(row);
    t.patch({ kind: "row-insert", rowId: "new", row, index: ROWS });
    t.scheduler.tick();
    expect(t.grid.getSelectionCount()).toEqual({ value: ROWS + 1, precision: "approximate" });
    await t.drain();
    expect(t.aux).toEqual(["count-selection"]);
    expect(t.grid.getSelectionCount().precision).toBe("exact");
  });

  it("T-SL-36 a group-update gives its own rule the new count; the group above it is not exact", async () => {
    const t = setup({}, ["countSelection"]);
    t.grid.setGroupBy([...byCcy, { field: "side" }]);
    await t.drain();
    const gbp = groupId(t.grid, "GBP");
    const grow = (rowCount: number, ...path: GroupKey[]) =>
      t.patch({ kind: "group-update", pathKey: encodePathKey(path), rowCount } as never);
    const ccy = { field: "ccy", value: "GBP" };
    toggleGroupSelection(t.grid, gbp);
    grow(107, ccy);
    t.scheduler.tick();
    expect(t.grid.getSelectionCount()).toEqual({ value: 107, precision: "exact" });
    grow(108, ccy, { field: "side", value: "bank" });
    t.scheduler.tick();
    expect(t.grid.getSelectionCount()).toEqual({ value: 107, precision: "approximate" });
  });

  it("T-SL-37 an unticked row that moves to another group moves its exception with it", async () => {
    const t = setup();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    const gbp = groupId(t.grid, "GBP");
    t.grid.toggleGroup(gbp);
    await t.drain();
    toggleGroupSelection(t.grid, gbp);
    t.grid.deselectRows(["r0"]);
    expect(t.grid.getSelectionCount()).toEqual({ value: 99, precision: "exact" });
    const moved = { ...t.rows[0]!, ccy: "EUR" };
    t.patch({ kind: "row-update", rowId: "r0", row: moved, previousRow: t.rows[0]! });
    t.scheduler.tick();
    t.adapter.setData([moved, ...t.rows.slice(1)]);
    await t.drain();
    // EUR is not ticked: the exception changes nothing there, and holds when the row comes back.
    expect(t.grid.getSelection().exclude.get("r0")).toBe("ccy=sEUR/");
    expect(t.grid.isRowSelected("r0")).toBe(false);
    expect(t.grid.getSelectionCount()).toEqual({ value: 99, precision: "exact" });
  });

  it("T-SL-38 ids that are not loaded are placed before a group can be ticked", async () => {
    const t = setup({ maxRowsPerRequest: 100 });
    t.grid.setGroupBy(byCcy);
    await t.drain();
    t.grid.selectRows(["r396"]);
    expect(t.grid.getSnapshot().selectionResolving).toBe(true);
    const gbp = groupId(t.grid, "GBP");
    expect(toggleGroupSelection(t.grid, gbp, "none").ok).toBe(false);
    await t.drain();
    expect(t.aux).toEqual(["resolve-paths"]);
    expect(toggleGroupSelection(t.grid, gbp, "none").ok).toBe(true);
    expect(t.selected()).toEqual([]);
  });

  it("T-SL-39 a cut-short answer to resolve-paths is completed", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r397", "r398", "r399"]);
    const { getRows } = t.adapter;
    t.adapter.getRows = async (query, ctx) => {
      const answer = await getRows(query, ctx);
      if (query.filter?.kind !== "id-in" || !answer.ok || answer.value.kind !== "flat")
        return answer;
      return { ok: true, value: { ...answer.value, rows: answer.value.rows.slice(0, 1) } };
    };
    t.grid.setGroupBy(byCcy);
    await t.drain();
    expect([...t.grid.getSelection().include.values()]).toEqual([
      "ccy=sEUR/",
      "ccy=sUSD/",
      "ccy=sJPY/",
    ]);
  });

  it("T-SL-40 stop drops a running count; start asks again and counts what it missed", async () => {
    const t = setup();
    await t.drain();
    const answers: ((n: number) => void)[] = [];
    t.adapter.countSelection = () =>
      new Promise((resolve) => answers.push((n) => resolve({ ok: true, value: n })));
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r399"]); // not loaded
    t.grid.refresh();
    await t.drain();
    expect(answers).toHaveLength(1);
    t.grid.stop();
    answers[0]!(7);
    t.grid.start();
    await t.drain();
    expect(t.grid.getSelectionCount().value).not.toBe(7);
    expect(answers).toHaveLength(2);
    answers[1]!(399);
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 399, precision: "exact" });
  });

  it("T-SL-41 a row ticked from an out-of-date copy is missing until it is read again", async () => {
    const t = setup();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain();
    const changed = t.rows.map((r) => (r.id === "r0" ? { ...r, amount: "9.99" } : r));
    // Another row goes too, so nobody says which values changed.
    t.adapter.setData(changed.slice(0, -1));
    t.scheduler.tick(); // it is heard, and the group is being read again
    t.grid.selectRows(["r0"]);
    expect(t.grid.getSelectedRows()).toEqual({ rows: [], missingIds: ["r0"] });
    await t.drain();
    expect(t.grid.getSelectedRows().rows.map((r) => r.amount)).toEqual(["9.99"]);
    // A new value alone is told, and the copy has it.
    t.adapter.setData(
      changed.slice(0, -1).map((r) => (r.id === "r0" ? { ...r, amount: "8.88" } : r)),
    );
    t.scheduler.tick();
    expect(t.grid.getSelectedRows().rows.map((r) => r.amount)).toEqual(["8.88"]);
  });

  it("cell ranges are a separate store", async () => {
    const t = setup();
    await t.drain();
    const range = {
      anchor: { rowId: "r0", columnId: "id" },
      focus: { rowId: "r2", columnId: "ccy" },
    };
    const ranges = vi.fn();
    t.grid.events.cellRangesChange.subscribe(ranges);
    t.grid.selectRows(["r1"]);
    t.grid.setCellRanges([range]);
    t.grid.setCellRanges([range]);
    expect(ranges).toHaveBeenCalledTimes(1);
    expect(t.grid.getSnapshot().cellRanges).toEqual([range]);
    t.grid.clearSelection();
    expect(t.grid.getSnapshot().cellRanges).toEqual([range]);
  });

  it("T-SL-55 turning the order of the groups around keeps the ticked groups", async () => {
    const t = setupServer({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.setGroupBy([{ field: "ccy", direction: "desc" }]);
    await t.drain();
    expect(t.grid.getSelection().rules.size).toBe(1);
  });

  it("T-SL-56 without the option, an export of the selection says why it is empty", async () => {
    const t = setupServer({ selection: undefined as never });
    await t.drain();
    const result = await t.grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok).toBe(false);
  });

  it("T-SL-59 an export of ticked rows holds every ticked row", async () => {
    const t = setupServer();
    await t.drain();
    t.grid.selectRows(["r0", "r1", "r2"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 3, precision: "exact" });
    const result = await t.grid.exportData({ format: "csv", scope: "selection" });
    if (!result.ok) throw result.error;
    expect(String(result.value.content).trim().split("\n")).toHaveLength(4);
  });

  it("T-SL-60 ticking a group drops its ticked rows that the filter hides, and names them", async () => {
    const t = setupServer({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.selectRows(["r1", "r5"]); // EUR, ledger
    await t.drain();
    t.grid.setFilter({ kind: "predicate", predicate: { field: "id", op: "neq", value: "r1" } });
    await t.drain();
    expect([...t.grid.getSelection().include.keys()]).toEqual(["r1", "r5"]);
    const narrowed = vi.fn();
    t.grid.events.selectionNarrowed.subscribe(narrowed);
    toggleGroupSelection(t.grid, groupId(t.grid, "EUR"), "all");
    await t.drain();
    // The group covers r5, which the filter shows; I1 of D-10 drops both ids.
    expect(narrowed).toHaveBeenCalledExactlyOnceWith({ dropped: ["ids"], ids: ["r1"] });
    const rows = await materialiseSelection(t.grid, { limit: 1000 });
    expect(rows.status === "ready" && rows.rows.map((r) => r.id)).not.toContain("r1");
    expect(rows.status === "ready" && rows.rows).toHaveLength(99);
  });

  it("T-SL-60 select-all names the ticked rows that the filter hides too", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0", "r1"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    const narrowed = vi.fn();
    t.grid.events.selectionNarrowed.subscribe(narrowed);
    t.grid.selectAllMatching();
    await t.drain();
    expect(narrowed).toHaveBeenCalledExactlyOnceWith({ dropped: ["ids"], ids: ["r1"] });
    t.grid.clearSelection();
    await t.drain();
    expect(narrowed).toHaveBeenCalledTimes(1);
  });

  it("T-SL-64 swapping the adapter clears the cell ranges: they name rows of the old one", async () => {
    const t = setup();
    await t.drain();
    const at = { rowId: "r0", columnId: "id" };
    t.grid.setCellRanges([{ anchor: at, focus: at }]);
    t.grid.setAdapter(setup().adapter);
    expect(t.grid.getSnapshot().cellRanges).toEqual([]);
  });

  it("T-KB-17 the open row keeps its data after eviction and still receives patches", async () => {
    const t = setup();
    await t.drain();
    const open = interactionOf(t.grid);
    open.setOpenRow("r1");
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    expect(t.grid.getRow("r1")).toBeUndefined();
    expect(open.getOpenRowData()?.amount).toBe("1.10");
    t.patch({
      kind: "cell-update",
      rowId: "r1",
      field: "amount",
      previousValue: "1.10",
      value: "2.20",
    });
    await t.drain();
    expect(open.getOpenRowData()?.amount).toBe("2.20");
  });
});

describe("materialiseSelection", () => {
  it("T-SL-13 returns every selected row, resident or not", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1", "r399"]);
    const out = await materialiseSelection(t.grid, { limit: 10 });
    expect(out.status === "ready" && out.rows.map((r) => r.id).sort()).toEqual(["r1", "r399"]);
    expect(t.aux).toEqual(["materialise"]);
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r0"]);
    const all = await materialiseSelection(t.grid, { limit: 1000 });
    expect(all.status === "ready" && all.rows.length).toBe(ROWS - 1);
    t.grid.clearSelection();
    expect(await materialiseSelection(t.grid, { limit: 1 })).toEqual({ status: "ready", rows: [] });
  });

  it("T-SL-14 over the limit it returns over-limit and no partial rows", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectAllMatching();
    const before = t.queries.length;
    expect(await materialiseSelection(t.grid, { limit: 50 })).toEqual({
      status: "over-limit",
      limit: 50,
    });
    expect(t.queries[before]?.range.limit).toBe(51);
    const ready = await materialiseSelection(t.grid, { limit: ROWS });
    expect(ready.status).toBe("ready");
  });

  it("T-SL-14 pages an adapter with a smaller page and never truncates", async () => {
    const t = setup();
    (t.adapter as { capabilities: unknown }).capabilities = {
      ...t.adapter.capabilities,
      maxPageSize: 60,
    };
    await t.drain();
    t.grid.selectAllMatching();
    const out = await materialiseSelection(t.grid, { limit: 1000 });
    expect(out.status === "ready" && out.rows.length).toBe(ROWS);
  });

  it("T-SL-27 ids that no longer exist are pruned and reported", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1", "gone"]);
    const out = await materialiseSelection(t.grid, { limit: 10 });
    expect(out.status).toBe("ready");
    expect(t.pruned).toEqual([["gone"]]);
    expect(t.selected()).toEqual(["r1"]);
  });
});

describe("getSelectionSummary", () => {
  const aggregations = [
    { field: "amount" as const, function: "sum" as const, as: "amount", by: ["side", "ccy"] },
  ];

  it("T-SL-22 is computed exactly from loaded rows and updated per toggle", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0", "r4", "r1"]);
    const first = await getSelectionSummary(t.grid, { aggregations });
    expect(first).toEqual({
      ok: true,
      value: {
        count: 3,
        precision: "exact",
        hiddenCount: 0,
        source: "loaded",
        byDimension: [
          { dimension: "bank", dimensions: ["bank", "GBP"], value: "4.20", count: 2 },
          { dimension: "ledger", dimensions: ["ledger", "EUR"], value: "1.10", count: 1 },
        ],
      },
    });
    t.grid.deselectRows(["r1"]);
    t.grid.selectRows(["r8"]);
    const second = await getSelectionSummary(t.grid, { aggregations });
    expect(second.ok && second.value.byDimension).toEqual([
      { dimension: "bank", dimensions: ["bank", "GBP"], value: "12.30", count: 3 },
    ]);
    expect(t.aux).toEqual([]);
  });

  it("T-SL-23 a filter-described selection asks the adapter; the last value stays readable", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0"]);
    await getSelectionSummary(t.grid, { aggregations });
    t.grid.selectAllMatching();
    const pending = getSelectionSummary(t.grid, { aggregations });
    expect(peekSelectionSummary(t.grid, { aggregations })).toMatchObject({
      stale: true,
      summary: { count: 1 },
    });
    const all = await pending;
    expect(all.ok && [all.value.count, all.value.source]).toEqual([ROWS, "adapter"]);
    expect(peekSelectionSummary(t.grid, { aggregations })?.stale).toBe(false);
    await getSelectionSummary(t.grid, { aggregations });
    expect(t.aux).toEqual(["selection-summary"]);
  });

  it("T-SL-23 rows that a scroll brings do not make it stale; a refresh and a change do", async () => {
    const t = setup();
    await t.drain();
    const isStale = () => peekSelectionSummary(t.grid, { aggregations })?.stale;
    t.grid.selectAllMatching();
    await getSelectionSummary(t.grid, { aggregations });
    const before = t.requests();
    t.grid.setViewport({ scrollTop: 9_000 });
    await t.drain();
    expect(t.requests()).toBeGreaterThan(before);
    expect(isStale()).toBe(false);
    await getSelectionSummary(t.grid, { aggregations });
    expect(t.aux).toEqual(["selection-summary"]);

    t.grid.refresh();
    await t.drain();
    expect(isStale()).toBe(true);
    await getSelectionSummary(t.grid, { aggregations });
    expect(isStale()).toBe(false);
    t.patch({
      kind: "cell-update",
      rowId: "r0",
      field: "amount",
      value: "7.00",
      previousValue: "0.10",
    });
    await t.drain();
    expect(isStale()).toBe(true);
  });

  it("T-SL-23 a ticked row that lands with another value makes it stale, though nobody told", async () => {
    const t = setup({ blockCache: { blockSize: 20, maxBlocks: 6 } });
    await t.drain();
    t.grid.selectRows(["r0"]);
    await getSelectionSummary(t.grid, { aggregations });
    // The server changes it in silence; a long scroll drops the block, and it is read again.
    const { getRows } = t.adapter;
    t.adapter.getRows = async (query, ctx) => {
      const answer = await getRows(query, ctx);
      if (!answer.ok || answer.value.kind !== "flat") return answer;
      const rows = answer.value.rows.map((r) => (r.id === "r0" ? { ...r, amount: "9.90" } : r));
      return { ...answer, value: { ...answer.value, rows } };
    };
    for (const scrollTop of [3_000, 6_000, 9_000, 12_000, 0]) {
      t.grid.setViewport({ scrollTop });
      await t.drain();
    }
    expect(t.grid.getRow("r0")?.amount).toBe("9.90");
    expect(peekSelectionSummary(t.grid, { aggregations })?.stale).toBe(true);
    const out = await getSelectionSummary(t.grid, { aggregations });
    expect(out.ok && out.value.byDimension[0]?.value).toBe("9.90");
  });

  it("T-SL-23 a row left out of a select-all that lands again as it was does not make it stale", async () => {
    const t = setup({ blockCache: { blockSize: 20, maxBlocks: 6 } });
    await t.drain();
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r0"]);
    await getSelectionSummary(t.grid, { aggregations });
    for (const scrollTop of [3_000, 6_000, 9_000, 12_000, 0]) {
      t.grid.setViewport({ scrollTop });
      await t.drain();
    }
    expect(t.grid.getRow("r0")).toBeDefined();
    expect(peekSelectionSummary(t.grid, { aggregations })?.stale).toBe(false);
  });

  it("T-SL-23 without summariseSelection it is an error, never a partial sum", async () => {
    const t = setup({}, ["summariseSelection"]);
    await t.drain();
    t.grid.selectAllMatching();
    expect((await getSelectionSummary(t.grid, { aggregations })).ok).toBe(false);
  });

  it("T-SL-49 a sum over rows that a refresh did not read again is not called exact", async () => {
    const t = setupServer({ blockCache: { maxBlocks: 4 } });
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

  it("T-SL-49 without summariseSelection a sum over rows from before a refresh is approximate", async () => {
    const t = setup({ blockCache: { blockSize: 20, maxBlocks: 6 } }, ["summariseSelection"]);
    await t.drain();
    t.grid.selectRows(["r1"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    t.grid.refresh();
    await t.drain();
    const out = await getSelectionSummary(t.grid, { aggregations });
    expect(out).toMatchObject({ ok: true, value: { precision: "approximate", source: "loaded" } });
  });

  it("T-SL-65 the sums of the old adapter are not carried over to the next one", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0", "r4"]);
    await getSelectionSummary(t.grid, { aggregations });
    // The next adapter shows the amounts in another unit.
    const next = setup().adapter;
    (next as { columns: unknown }).columns = next.columns.map((column) =>
      column.id === "amount" ? { id: "amount", type: "custom", valueGetter: () => "1.00" } : column,
    );
    t.grid.setAdapter(next);
    expect(peekSelectionSummary(t.grid, { aggregations })).toBeUndefined();
    await t.drain();
    t.grid.selectRows(["r8"]);
    const out = await getSelectionSummary(t.grid, { aggregations });
    expect(out.ok && out.value.byDimension.map((d) => d.value)).toEqual(["1.00"]);
  });

  it("T-SL-21 hiddenCount is the ticked rows outside the current filter", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0", "r1", "r2"]);
    t.grid.setFilter(eq("ccy", "GBP"));
    await t.drain();
    const out = await getSelectionSummary(t.grid, { aggregations: [] });
    expect(out.ok && out.value.hiddenCount).toBe(2);
    expect(t.aux).toEqual(["matches"]);
    const bare = setup({}, ["matches"]);
    await bare.drain();
    bare.grid.selectRows(["r0"]);
    const unknown = await getSelectionSummary(bare.grid, { aggregations: [] });
    expect(unknown.ok && unknown.value.hiddenCount).toBeUndefined();
  });

  it("T-SL-89 hiddenCount is right while the new rows are on their way: the old ones are still there", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r0", "r1", "r2"]);
    await getSelectionSummary(t.grid, { aggregations: [] });
    t.grid.setFilter(eq("ccy", "GBP"));
    expect(t.grid.getRow("r1")).toBeDefined();
    const early = getSelectionSummary(t.grid, { aggregations: [] });
    await t.drain();
    const out = await early;
    expect(out.ok && out.value.hiddenCount).toBe(2);
    // A ticked row that landed again may have another amount, but which rows match is known.
    const again = await getSelectionSummary(t.grid, { aggregations: [] });
    expect(again.ok && again.value.hiddenCount).toBe(2);
    expect(t.aux).toEqual(["matches"]);
  });
});
