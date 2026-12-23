import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createGrid,
  densityOf,
  InMemoryAdapter,
  Operator,
  querySurface,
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
const setup = async (withSurface = true) => {
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  const requests = vi.spyOn(adapter, "getRows");
  const api = createGrid<Row>({
    adapter,
    getRowId,
    ...(withSurface && { querySurface: querySurface() }),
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
