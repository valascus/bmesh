// Independent review of P8-d2: each test states what should happen.
import {
  createGrid,
  InMemoryAdapter,
  diffViewState,
  Operator,
  querySurface,
  viewState,
  type ColumnDef,
  type GridApi,
} from "@bmesh/core";
import {
  BMesh,
  columnWidthFacts,
  insertColumnAfter,
  listColumns,
  moveColumn,
  resetColumns,
  resizeColumn,
  showColumn,
  useColumnChooser,
  useToolbarModel,
} from "@bmesh/react";
import { linkColumns } from "../../multi-grid/src/link-columns";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BMeshColumnChooser } from "./column-chooser";
import { BMeshToolbarFilters, BMeshToolbarGroups } from "./toolbar-parts";

interface Row {
  id: string;
  name: string;
  status: string;
  amount: number;
}
const columns: ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string", header: "Name", lockVisible: true },
  { id: "status", field: "status", type: "string", header: "Status" },
  { id: "amount", field: "amount", type: "number", header: "Amount" },
];
const getRowId = (row: Row) => row.id;
const rows = [
  { id: "1", name: "A", status: "open", amount: 1 },
  { id: "2", name: "B", status: "closed", amount: 2 },
];
const grids: { destroy(): void }[] = [];
const settle = () => act(() => new Promise((done) => setTimeout(done, 40)));
const makeGrid = (
  options: { surface?: boolean; hidden?: string[]; cols?: ColumnDef<Row>[] } = {},
) => {
  const adapter = new InMemoryAdapter<Row>({ rows, columns: options.cols ?? columns, getRowId });
  const requests = vi.spyOn(adapter, "getRows");
  const api = createGrid<Row>({
    adapter,
    getRowId,
    ...(options.surface !== false && { querySurface: querySurface() }),
    ...(options.hidden && {
      initialState: {
        columns: { order: [], widths: {}, pinned: {}, hidden: options.hidden },
      } as never,
    }),
  });
  grids.push(api);
  api.start();
  return { api, requests };
};
const Toolbar = ({ api }: { api: GridApi<Row> }) => {
  const model = useToolbarModel(api);
  return (
    <>
      <BMeshToolbarFilters api={api} model={model} />
      <BMeshToolbarGroups api={api} model={model} />
    </>
  );
};
afterEach(() => {
  cleanup();
  for (const grid of grids.splice(0)) grid.destroy();
});

describe("review P8-d2", () => {
  it("a lockVisible column that the initial state hides can be shown in the chooser", async () => {
    const { api } = makeGrid({ hidden: ["name"] });
    render(<BMeshColumnChooser api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    const box = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Name" });
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(false);
  });

  it("the filters dialog says something for a filter of the app that it counts", async () => {
    const { api } = makeGrid();
    api.setFilterSlot("quick:open", {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });
    render(<Toolbar api={api} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "1 filter" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryAllByRole("listitem").length).toBeGreaterThan(0);
  });

  it("the toolbar model knows of a sort on a hidden column", async () => {
    const { api } = makeGrid();
    api.setSort([{ field: "status", direction: "desc" }]);
    api.setColumnVisibility("status", false);
    const { result } = renderHook(() => useToolbarModel(api));
    await settle();
    const { filters, look, ...rest } = result.current;
    void look;
    // Nothing in the model says "sort", so an app cannot show it from here.
    expect(filters.isActive || "sorting" in rest || "sort" in rest).toBe(true);
  });

  it("the toolbar model shows a filter and a group on a hidden column", async () => {
    const { api } = makeGrid();
    api.setColumnFilter("status", { op: "eq", value: "open" });
    api.setGroupBy([{ field: "status" }]);
    api.setColumnVisibility("status", false);
    const { result } = renderHook(() => useToolbarModel(api));
    await settle();
    expect(result.current.filters.columns.map((f) => f.label)).toEqual(["Status Equals open"]);
    expect(result.current.grouping.levels.map((l) => l.label)).toEqual(["Status"]);
  });

  it("clear filters is one request without a query surface too", async () => {
    const { api, requests } = makeGrid({ surface: false });
    const { result } = renderHook(() => useToolbarModel(api));
    await settle();
    act(() => {
      api.setColumnFilter("status", { op: "eq", value: "open" });
      api.setFilter({
        kind: "predicate",
        predicate: { field: "name", op: Operator.Eq, value: "A" },
      });
    });
    await settle();
    requests.mockClear();
    act(() => result.current.filters.clearAll());
    await settle();
    expect(result.current.filters.isActive).toBe(false);
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it("a second export in the same tick is refused", async () => {
    const { api } = makeGrid();
    const exporting = vi.spyOn(api, "exportData");
    const { result } = renderHook(() => useToolbarModel(api));
    await settle();
    await act(async () => {
      await Promise.all([
        result.current.exporting.run({ format: "csv" }),
        result.current.exporting.run({ format: "csv" }),
      ]);
    });
    expect(exporting).toHaveBeenCalledTimes(1);
  });

  it("a refusal is said in the words of the messages", async () => {
    const { api } = makeGrid();
    api.setMessages({
      ...api.getSnapshot().messages,
      "bmesh.columns.alwaysShown": "(sempre)",
    } as never);
    const { result } = renderHook(() => useColumnChooser(api));
    act(() => void result.current.setVisible("name", false));
    expect(result.current.announcement).not.toMatch(/is always shown|must remain/);
  });

  it("two columns on one field: the other is not offered when it can do nothing", async () => {
    const { api } = makeGrid({
      cols: [...columns, { id: "status2", field: "status", type: "string", header: "Status text" }],
    });
    api.setGroupBy([{ field: "status" }]);
    const { result } = renderHook(() => useToolbarModel(api));
    await settle();
    expect(result.current.grouping.available.map((c) => c.columnId)).not.toContain("status2");
  });

  it("a move keeps the place of a column that the adapter lacks for now", async () => {
    const { api } = makeGrid();
    api.applyColumnState({ order: ["later", "name", "status", "amount"] });
    moveColumn(api, "amount", -1);
    expect(api.getState().columns.order).toEqual(["later", "name", "amount", "status"]);
  });

  it("removing a filter or adding a group leaves the focus in the dialog", async () => {
    const { api } = makeGrid();
    api.setColumnFilter("status", { op: "eq", value: "open" });
    api.setColumnFilter("name", { op: "eq", value: "A" });
    render(<Toolbar api={api} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "2 filters" }));
    const remove = await screen.findByRole("button", { name: /Remove filter: Status/ });
    remove.focus();
    fireEvent.click(remove);
    await settle();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  it("the chooser follows a new adapter while it is open", async () => {
    const { api } = makeGrid();
    render(
      <>
        <BMeshColumnChooser api={api} />
        <BMesh api={api} aria-label="x" />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    await screen.findByRole("dialog");
    await act(async () => {
      api.setAdapter(
        new InMemoryAdapter<Row>({ rows, getRowId, columns: [columns[0]!, columns[2]!] }),
      );
    });
    await settle();
    expect(screen.queryByRole("checkbox", { name: "Status" })).toBeNull();
    expect(screen.getByText("2 of 2 shown")).toBeTruthy();
  });

  it("a filter on a column that a new adapter lacks is not hidden from the toolbar", async () => {
    const { api } = makeGrid();
    api.setColumnFilter("status", { op: "eq", value: "open" });
    const { result } = renderHook(() => useToolbarModel(api));
    await settle();
    let ok: unknown;
    await act(async () => {
      ok = api.setAdapter(
        new InMemoryAdapter<Row>({ rows, getRowId, columns: [columns[0]!, columns[2]!] }),
      );
    });
    await settle();
    console.log("setAdapter", JSON.stringify(ok), JSON.stringify(api.getSnapshot().columnFilters));
    expect(result.current.filters.count).toBe(
      Object.keys(api.getSnapshot().columnFilters ?? {}).length,
    );
  });

  const makeViewGrid = async (over: Partial<ColumnDef<Row>> = {}, many = 0) => {
    const extra = Array.from({ length: many }, (_, i) => ({
      id: `x${i}`,
      field: "name",
      type: "string",
      header: `X ${i}`,
    })) as ColumnDef<Row>[];
    const cols = [
      ...columns.map((c) => (c.id === "status" ? { ...c, ...over } : c)),
      ...extra,
    ] as ColumnDef<Row>[];
    const adapter = new InMemoryAdapter<Row>({ rows, columns: cols, getRowId });
    const requests = vi.spyOn(adapter, "getRows");
    const api = createGrid<Row>({
      adapter,
      getRowId,
      querySurface: querySurface(),
      viewState: viewState(),
    });
    grids.push(api);
    api.start();
    await settle();
    requests.mockClear();
    return { api, requests };
  };
  const dirty = (api: GridApi<Row>) => diffViewState(api.getDefaultViewState(), api.getViewState());

  it("holds: each act is one publication, no request, in linked tables too; a view goes back to clean", async () => {
    const a = await makeViewGrid({}, 57);
    const b = await makeViewGrid({ lockVisible: true }, 57);
    const unlink = linkColumns([a.api, b.api]);
    const pubs = [0, 0];
    a.api.subscribe(() => void (pubs[0]! += 1));
    b.api.subscribe(() => void (pubs[1]! += 1));
    const step = (act: () => unknown, expected: [number, number]) => {
      pubs[0] = pubs[1] = 0;
      act();
      expect([act.toString(), ...pubs]).toEqual([act.toString(), ...expected]);
    };
    expect(listColumns(a.api)).toHaveLength(60);
    step(() => moveColumn(a.api, "amount", 1), [1, 1]);
    expect(dirty(a.api)).toHaveLength(1);
    step(() => moveColumn(a.api, "amount", -1), [1, 1]);
    expect(dirty(a.api)).toEqual([]);
    step(() => showColumn(a.api, "amount", false), [1, 1]);
    step(() => insertColumnAfter(a.api, "x9", "amount"), [1, 1]);
    step(() => resizeColumn(a.api, "x3", 1), [1, 1]);
    // Locked in the other table: it stays there.
    step(() => showColumn(a.api, "status", false), [1, 0]);
    expect(b.api.getState().columns.hidden).toEqual([]);
    step(() => resetColumns(a.api), [1, 1]);
    expect(dirty(a.api)).toEqual([]);
    await settle();
    expect(a.requests).not.toHaveBeenCalled();
    expect(b.requests).not.toHaveBeenCalled();
    unlink();
  });

  it("holds: an auto width takes a step from what is on screen", async () => {
    const { api, requests } = await makeViewGrid();
    api.applyColumnState({ widths: { status: "auto" } });
    const { width, wider } = columnWidthFacts(api, "status");
    expect(wider).toBe(width + 20);
    resizeColumn(api, "status", 1);
    expect(api.getState().columns.widths.status).toBe(wider);
    await settle();
    expect(requests).not.toHaveBeenCalled();
  });

  it("holds: a column that its definition pins can go to the other side and back", async () => {
    const { api } = await makeViewGrid({ pinned: "start" });
    api.setColumnPinning("status", "end");
    expect(listColumns(api).find((c) => c.id === "status")).toMatchObject({
      zone: "end",
      pinnedByDefinition: true,
    });
    api.setColumnPinning("status", "start");
    expect(listColumns(api).find((c) => c.id === "status")?.zone).toBe("start");
  });

  it("holds: the chooser follows a view that is applied while it is open", async () => {
    const { api } = await makeViewGrid();
    const first = api.getViewState();
    render(<BMeshColumnChooser api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    await screen.findByRole("dialog");
    act(() => void showColumn(api, "amount", false));
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Amount" }).checked).toBe(false);
    act(() => void api.applyViewState(first));
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Amount" }).checked).toBe(true);
  });
});
