import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blockExport,
  createGrid,
  densityOf,
  InMemoryAdapter,
  Operator,
  querySurface,
  scopedSelection,
  type ColumnDef,
  type FilterExpr,
} from "@bmesh/core";
import { useToolbarModel } from "./use-toolbar-model";

interface Row {
  id: string;
  name: string;
  amount: number;
  status: string;
}
const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "ID", system: true },
  { id: "name", field: "name", type: "string", header: "Name", groupable: false },
  { id: "amount", field: "amount", type: "currency", currency: "EUR", header: "Amount" },
  { id: "state", field: "status", type: "string", header: "Status" },
];
const getRowId = (row: Row) => row.id;
const rows = ["open", "closed", "open"].map((status, i) => ({
  id: String(i),
  name: `Name ${i}`,
  amount: i,
  status,
}));
const open: FilterExpr<Row> = {
  kind: "predicate",
  predicate: { field: "status", op: Operator.Eq, value: "open" },
};

const grids: { destroy(): void }[] = [];
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));
const setup = async (
  withSurface = true,
  schema = columns,
  surface: Parameters<typeof querySurface<Row>>[0] = {},
) => {
  const adapter = new InMemoryAdapter<Row>({ rows, columns: schema, getRowId });
  const requests = vi.spyOn(adapter, "getRows");
  const api = createGrid<Row>({
    adapter,
    getRowId,
    ...(withSurface && { querySurface: querySurface<Row>(surface) }),
  });
  grids.push(api);
  api.start();
  let renders = 0;
  const { result } = renderHook(() => {
    renders += 1;
    return useToolbarModel(api);
  });
  await settle();
  requests.mockClear();
  return { api, requests, model: () => result.current, renders: () => renders };
};

afterEach(() => {
  cleanup();
  for (const grid of grids.splice(0)) grid.destroy();
});

describe("T-CP-15 useToolbarModel", () => {
  it("counts filters, slots and the app's filter; Clear is one request and keeps the scope", async () => {
    const { api, requests, model } = await setup();
    expect(model().filters).toMatchObject({ count: 0, isActive: false });
    act(() => {
      api.setFilterSlot("scope", open);
      api.setFilterSlot("quick:open", open);
      api.setFilter(open);
      api.setColumnFilter("state", { op: "eq", value: "open" });
      model().search.set("name ");
    });
    await settle();
    expect(model().filters).toMatchObject({
      count: 3,
      isActive: true,
      hasUserFilter: true,
      slots: ["quick:open"],
      columns: [{ columnId: "state", label: "Status Equals open" }],
    });
    // The space that was typed stays in the input.
    expect(model().search.text).toBe("name ");
    requests.mockClear();
    act(() => model().filters.clearAll());
    await settle();
    expect(model().filters).toMatchObject({ count: 0, isActive: false });
    expect(model().search.text).toBe("");
    expect(Object.keys(api.getFilterSlots())).toEqual(["scope"]);
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it("follows a search that something else set or cleared", async () => {
    const { api, model } = await setup();
    act(() => void model().search.set("name"));
    await settle();
    act(() => void api.setSearch(""));
    await settle();
    expect(model().search.text).toBe("");
    act(() => void api.setSearch("other"));
    await settle();
    expect(model().search.text).toBe("other");
  });

  it("a grid without a query surface refuses a search and does not show it", async () => {
    const { model } = await setup(false);
    let result: { ok: boolean } | undefined;
    act(() => void (result = model().search.set("x")));
    expect(result?.ok).toBe(false);
    expect(model().search.text).toBe("");
  });

  it("offers the columns to group by, by column id, and takes them away", async () => {
    const { api, model } = await setup();
    // No system column, no amount, and not the one that says no.
    expect(model().grouping.available).toEqual([{ columnId: "state", label: "Status" }]);
    act(() => void model().grouping.add("state"));
    expect(api.getState().groupBy).toEqual([{ field: "status" }]);
    await settle();
    expect(model().grouping).toMatchObject({
      levels: [{ columnId: "state", label: "Status" }],
      available: [],
    });
    act(() => void model().grouping.remove("state"));
    await settle();
    expect(model().grouping.levels).toEqual([]);
    expect(model().grouping.add("nothing").ok).toBe(false);
  });

  it("reads and sets the look, without a request", async () => {
    const { api, requests, model } = await setup();
    act(() => {
      model().look.set({ banded: true, lines: "all" });
      model().look.setRowHeight(40);
    });
    expect(model().look).toMatchObject({ banded: true, lines: "all", rowHeight: 40 });
    const release = densityOf(api).setControlGuard((name) => name === "look");
    act(() => void model().look.setRowHeight(28));
    expect(model().look).toMatchObject({ isLookControlled: true, isDensityControlled: false });
    expect(model().look.set({ banded: false }).ok).toBe(false);
    release();
    await settle();
    expect(requests).not.toHaveBeenCalled();
  });

  it("exports one file at a time", async () => {
    const { model } = await setup();
    expect(model().exporting.formats).toEqual(["csv"]);
    let first: Promise<{ ok: boolean }> | undefined;
    act(() => void (first = model().exporting.run({ format: "csv" })));
    expect(model().exporting.isPending).toBe(true);
    expect((await model().exporting.run({ format: "csv" })).ok).toBe(false);
    await act(async () => void (await first));
    expect((await first)?.ok).toBe(true);
    expect(model().exporting.isPending).toBe(false);
  });

  it("T-CP-35 offers the formats that the grid can write when the server writes none", async () => {
    for (const [withExporter, own, formats] of [
      [false, [], []],
      [true, [], ["csv"]],
      [true, ["csv"], ["csv"]],
    ] as const) {
      const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
      Object.assign(adapter, { capabilities: { ...adapter.capabilities, exportFormats: own } });
      const api = createGrid<Row>({
        adapter,
        getRowId,
        selection: scopedSelection(),
        ...(withExporter && { exporter: blockExport() }),
      });
      grids.push(api);
      api.start();
      const { result } = renderHook(() => useToolbarModel(api));
      await settle();
      expect(result.current.exporting.formats).toEqual(formats);
      if (!withExporter) continue;
      let answer: Awaited<ReturnType<typeof api.exportData>> | undefined;
      await act(async () => void (answer = await result.current.exporting.run({ format: "csv" })));
      expect(answer).toMatchObject({ ok: true, value: { rowCount: 3 } });
    }
  });

  it("T-RN-08 does not render for a focus move, a scroll or a selection", async () => {
    const { api, renders } = await setup();
    const before = renders();
    act(() => {
      api.focusCell("1", "name");
      api.setViewport({ scrollTop: 10 });
      api.selectRows(["1"]);
    });
    await settle();
    expect(renders()).toBe(before);
  });
});

describe("T-CP-20 the sort of the model", () => {
  it("lists every sort in order, also by a hidden column; turns and removes it", async () => {
    const { api, model } = await setup();
    act(() => {
      api.setSort([
        { field: "status", direction: "desc" },
        { field: "name", direction: "asc" },
      ]);
      api.setColumnVisibility("state", false);
    });
    await settle();
    expect(model().sorting.levels).toEqual([
      { columnId: "state", label: "Status", direction: "desc", position: 1 },
      { columnId: "name", label: "Name", direction: "asc", position: 2 },
    ]);
    act(() => void model().sorting.setDirection("state", "asc"));
    await settle();
    expect(api.getState().sort?.[0]).toEqual({ field: "status", direction: "asc" });
    act(() => void model().sorting.remove("state"));
    await settle();
    expect(model().sorting.levels.map(({ columnId }) => columnId)).toEqual(["name"]);
    act(() => void model().sorting.clear());
    await settle();
    expect(model().sorting.levels).toEqual([]);
    expect(api.getState().sort).toBeUndefined();
  });

  it("filters and groups of a hidden column are listed too", async () => {
    const { api, model } = await setup();
    act(() => {
      api.setColumnFilter("state", { op: "eq", value: "open" });
      api.setGroupBy([{ field: "status" }]);
      api.setColumnVisibility("state", false);
    });
    await settle();
    expect(model().filters.columns.map(({ label }) => label)).toEqual(["Status Equals open"]);
    expect(model().grouping.levels.map(({ label }) => label)).toEqual(["Status"]);
  });
});

describe("T-CP-21 what is counted is listed", () => {
  it("a slot and the filter of the page have words, and can be taken away one by one", async () => {
    const { api, model } = await setup();
    act(() => {
      api.setFilterSlot("scope", open);
      api.setFilterSlot("quick:open", open);
      api.setFilter({
        kind: "predicate",
        predicate: { field: "name", op: Operator.Neq, value: "Name 9" },
      });
      api.setColumnFilter("state", { op: "eq", value: "open" });
    });
    await settle();
    expect(model().filters.items.map(({ id, label }) => [id, label])).toEqual([
      ["column:state", "Status Equals open"],
      ["slot:quick:open", "open"],
      ["user", "Filter of the page"],
    ]);
    for (const left of [2, 1, 0]) {
      expect(model().filters.count).toBe(model().filters.items.length);
      act(() => void model().filters.items[0]!.clear());
      await settle();
      expect(model().filters.count).toBe(left);
    }
    expect(Object.keys(api.getFilterSlots())).toEqual(["scope"]);
  });

  it("the app gives the words for its slots", async () => {
    const { api } = await setup();
    act(() => void api.setFilterSlot("quick:open", open));
    const { result } = renderHook(() =>
      useToolbarModel(api, { slotLabel: (slot) => `Only ${slot}` }),
    );
    expect(result.current.filters.items.map(({ label }) => label)).toEqual(["Only quick:open"]);
  });
});

describe("T-CP-24 one export at a time", () => {
  it("refuses the second of one tick, also from another toolbar, and takes the next one", async () => {
    const { api, model } = await setup();
    const other = renderHook(() => useToolbarModel(api));
    const exportData = vi.spyOn(api, "exportData");
    await act(async () => {
      const results = await Promise.all([
        model().exporting.run({ format: "csv" }),
        model().exporting.run({ format: "csv" }),
        other.result.current.exporting.run({ format: "csv" }),
      ]);
      expect(results.map(({ ok }) => ok)).toEqual([true, false, false]);
      expect(results[1]).toMatchObject({ error: { message: "An export is running" } });
    });
    expect(exportData).toHaveBeenCalledTimes(1);
    exportData.mockRejectedValueOnce(new Error("no"));
    await act(async () => {
      await expect(model().exporting.run({ format: "csv" })).rejects.toThrow("no");
      expect((await model().exporting.run({ format: "csv" })).ok).toBe(true);
    });
  });
});

describe("T-CP-26 two columns on one field", () => {
  it("the other one is not offered once the field groups", async () => {
    const { api, model } = await setup(true, [
      ...columns,
      { id: "state2", field: "status", type: "string", header: "Status text" },
    ]);
    const offered = () => model().grouping.available.map(({ columnId }) => columnId);
    expect(offered()).toEqual(["state", "state2"]);
    act(() => void api.setGroupBy([{ field: "status" }]));
    await settle();
    expect(offered()).toEqual([]);
  });
});

describe("T-CP-30 Clear", () => {
  it("does not wait for the debounce of the search", async () => {
    const { requests, model } = await setup(true, columns, { searchDebounceMs: 60_000 });
    act(() => {
      model().search.set("name");
      model().search.commit();
    });
    await settle();
    requests.mockClear();
    act(() => model().filters.clearAll());
    await settle();
    expect(requests).toHaveBeenCalledTimes(1);
    expect(requests.mock.calls[0]?.[0].search).toBeUndefined();
  });

  it("is one request without a query surface too", async () => {
    const { api, requests, model } = await setup(false);
    act(() => {
      api.setColumnFilter("state", { op: "eq", value: "open" });
      api.setFilter(open);
    });
    await settle();
    requests.mockClear();
    act(() => model().filters.clearAll());
    await settle();
    expect(model().filters.isActive).toBe(false);
    expect(requests).toHaveBeenCalledTimes(1);
  });
});
