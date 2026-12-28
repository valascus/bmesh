// @vitest-environment happy-dom
/** `useLocalRows`: the rows of a component as an adapter, and an adapter that is swapped with its columns. */
import { InMemoryAdapter, deferredLive, querySurface, viewState, type GridApi } from "@bmesh/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Activity, StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { defineColumns } from "../columns/define-columns";
import { BMesh } from "../components/bmesh";
import { settleReal } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi, type UseGridApiOptions } from "./use-grid-api";
import { useLocalRows } from "./use-local-rows";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  name: string;
  size: number;
}
const getRowId = (row: Row) => row.id;
const columns = defineColumns<Row>([
  { field: "name", type: "string", header: "Name" },
  { field: "size", type: "number", header: "Size" },
]);
const make = (count: number, mark = "row"): Row[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${i}`, name: `${mark} ${i}`, size: i }));

let stub: ViewportStub;
let api: GridApi<Row>;
let read: MockInstance;
let error: MockInstance;
beforeEach(() => {
  stub = stubViewportSize();
  read = vi.spyOn(InMemoryAdapter.prototype, "getRows");
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  stub.restore();
  vi.restoreAllMocks();
});
const settle = () => act(async () => settleReal(60));

type PageProps = Partial<UseGridApiOptions<Row>> & {
  readonly rows: readonly Row[];
  readonly list?: typeof columns;
};
const Page = ({ rows, list = columns, ...options }: PageProps): ReactNode => {
  const adapter = useLocalRows({ rows, columns: list, getRowId });
  api = useGridApi<Row>({ adapter, getRowId, columns: list, ...options });
  return <BMesh api={api} aria-label="Rows" />;
};
const cell = (id: string, column = "name") =>
  document.querySelector(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="${column}"]`)
    ?.textContent;
const texts = () => document.body.textContent ?? "";

describe("useLocalRows", () => {
  it("shows the rows with one read, in StrictMode too, and the one-piece form takes it", async () => {
    const One = ({ rows }: { rows: readonly Row[] }) => {
      const adapter = useLocalRows({ rows, columns, getRowId });
      return <BMesh adapter={adapter} columns={columns} getRowId={getRowId} aria-label="Rows" />;
    };
    const page = render(<One rows={make(3)} />, { wrapper: StrictMode });
    await settle();
    expect(cell("2")).toBe("row 2");
    expect(read).toHaveBeenCalledTimes(1);
    page.rerender(<One rows={make(4, "new")} />);
    await settle();
    expect([cell("0"), cell("3")]).toEqual(["new 0", "new 3"]);
    expect(error).not.toHaveBeenCalled();
  });

  it("100 renders with the same rows give no patch and no read, equal rows in a new array no read", async () => {
    const set = vi.spyOn(InMemoryAdapter.prototype, "setData");
    const rows = make(5);
    const page = render(<Page rows={rows} />);
    await settle();
    const patches = vi.fn();
    api.subscribe(patches);
    const first = api;
    for (let i = 0; i < 100; i += 1) page.rerender(<Page rows={rows} />);
    await settle();
    expect(set).not.toHaveBeenCalled();
    expect(patches).not.toHaveBeenCalled();
    page.rerender(<Page rows={[...rows]} />);
    page.rerender(<Page rows={make(5)} />);
    await settle();
    expect(set).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(api).toBe(first);
  });

  it("new rows keep the selection and the adapter", async () => {
    const page = render(<Page rows={make(5)} />);
    await settle();
    act(() => api.selectRows(["1", "4"]));
    page.rerender(<Page rows={make(4, "new")} />);
    await settle();
    expect(cell("1")).toBe("new 1");
    expect(cell("4")).toBeUndefined();
    expect(api.isRowSelected("1")).toBe(true);
    // A row is gone: the block it was in is read again, as for every live delete. Nothing starts anew.
    const reasons = read.mock.calls.map(([, ctx]) => ctx?.reason?.kind);
    expect(reasons).toEqual(["initial", "invalidate"]);
  });

  it("a saved view is applied after new rows, and stays with the next ones", async () => {
    const views = viewState();
    const page = render(<Page rows={make(5)} viewState={views} />);
    await settle();
    act(() => {
      api.setSort([{ field: "size", direction: "desc" }]);
      api.setColumnWidth("name", 321);
    });
    await settle();
    const saved = api.getViewState();
    act(() => void api.resetViewState());
    page.rerender(<Page rows={make(4, "new")} viewState={views} />);
    await settle();
    act(() =>
      expect(api.applyViewState(saved)).toMatchObject({ ok: true, value: { dropped: [] } }),
    );
    await settle();
    const order = () => api.getLoadedRows().map(getRowId);
    expect(order()).toEqual(["3", "2", "1", "0"]);
    page.rerender(<Page rows={make(6, "more")} viewState={views} />);
    await settle();
    expect(order()).toEqual(["5", "4", "3", "2", "1", "0"]);
    expect(cell("5")).toBe("more 5");
    expect(api.getSnapshot().columnLayout.widths.name).toBe(321);
    expect(api.getViewState()).toEqual(saved);
  });

  it("rows that changed while the grid was hidden show when it is back", async () => {
    const App = ({ mode, rows }: { mode: "hidden" | "visible"; rows: readonly Row[] }) => (
      <Activity mode={mode}>
        <Page rows={rows} />
      </Activity>
    );
    const page = render(<App mode="visible" rows={make(2)} />);
    await settle();
    page.rerender(<App mode="hidden" rows={make(2)} />);
    await settle();
    page.rerender(<App mode="hidden" rows={make(3, "new")} />);
    await settle();
    page.rerender(<App mode="visible" rows={make(3, "new")} />);
    await settle();
    expect(cell("2")).toBe("new 2");
  });

  it("bad rows: the page stays, the old rows stay, the grid says why; good rows end it", async () => {
    const page = render(<Page rows={make(3)} />);
    await settle();
    const twice = [...make(3, "bad"), { id: "0", name: "bad", size: 0 }];
    page.rerender(<Page rows={twice} />);
    await settle();
    expect(cell("0")).toBe("row 0");
    expect(texts()).toContain("twice");
    expect(api.getSnapshot().queryState).toMatchObject({ blockError: { kind: "validation" } });
    // Asked again it is the same answer, and what reads beside the view still has the old rows.
    act(() => void api.retry());
    await settle();
    expect(texts()).toContain("twice");

    read.mockClear();
    page.rerender(<Page rows={make(4, "good")} />);
    await settle();
    expect([cell("0"), cell("3")]).toEqual(["good 0", "good 3"]);
    expect(texts()).not.toContain("twice");
    expect(read).toHaveBeenCalledTimes(1);

    // The very rows of before: nothing changed, and still the error goes.
    page.rerender(<Page rows={twice} />);
    await settle();
    expect(texts()).toContain("twice");
    page.rerender(<Page rows={make(4, "good")} />);
    await settle();
    expect(texts()).not.toContain("twice");
  });

  it("what was asked for while the rows were bad comes with the good ones: another place, another sort", async () => {
    const rows = make(2000);
    const page = render(<Page rows={rows} />);
    await settle();
    page.rerender(<Page rows={[...rows, rows[0]!]} />);
    await settle();
    act(() => void api.setViewport({ scrollTop: 1500 * 32 }));
    await settle();
    expect(cell("1500")).toBeUndefined();
    expect(texts()).toContain("twice");
    page.rerender(<Page rows={[...rows]} />);
    await settle();
    expect(cell("1500")).toBe("row 1500");
    expect(texts()).not.toContain("twice");

    page.rerender(<Page rows={[...rows, rows[0]!]} />);
    await settle();
    act(() => void api.setSort([{ field: "size", direction: "desc" }]));
    await settle();
    expect(texts()).toContain("twice");
    page.rerender(<Page rows={[...rows]} />);
    await settle();
    expect(cell("1999")).toBe("row 1999");
    expect(texts()).not.toContain("twice");
  });

  it("bad rows of a grouped view: its groups stay and the grid says why", async () => {
    const grouped = { initialState: { groupBy: [{ field: "name" as const }] } };
    const rows = make(3, "g").map((row) => ({ ...row, name: "same" }));
    const page = render(<Page rows={rows} {...grouped} />);
    await settle();
    expect(texts()).toContain("same");
    page.rerender(<Page rows={[...rows, rows[0]!]} {...grouped} />);
    await settle();
    expect(texts()).toContain("same");
    expect(texts()).toContain("twice");
    page.rerender(<Page rows={[...rows]} {...grouped} />);
    await settle();
    expect(texts()).not.toContain("twice");
  });

  it("bad rows at the start show the error, and good ones end it", async () => {
    const page = render(<Page rows={[{ id: "", name: "x", size: 1 }]} />);
    await settle();
    expect(api.getSnapshot().queryState.kind).toBe("error");
    page.rerender(<Page rows={make(2)} />);
    await settle();
    expect(cell("1")).toBe("row 1");
  });

  it("with live changes that wait, bad rows do not take the page down", async () => {
    const live = deferredLive();
    const page = render(<Page rows={make(3)} live={live} />);
    await settle();
    page.rerender(<Page rows={[...make(3), make(1)[0]!]} live={live} />);
    await settle();
    expect(cell("0")).toBe("row 0");
  });

  it("a schema fact that differs later is said once, with the way out; the rest is applied", async () => {
    const page = render(<Page rows={make(2)} />);
    await settle();
    const wider = defineColumns<Row>([
      { field: "name", type: "string", header: "Full name" },
      { field: "size", type: "number", header: "Size" },
    ]);
    page.rerender(<Page rows={make(2)} list={wider} />);
    await settle();
    expect(texts()).toContain("Full name");
    expect(error).not.toHaveBeenCalled();

    const other = () =>
      defineColumns<Row>([
        { field: "name", type: "string", header: "Full name" },
        { field: "size", type: "string", header: "Size" },
      ]);
    page.rerender(<Page rows={make(2)} list={other()} />);
    page.rerender(<Page rows={make(2)} list={other()} />);
    await settle();
    const said = error.mock.calls.map(([text]) => String(text)).filter((t) => t.includes("`key`"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('"size"');
    expect(cell("1")).toBe("row 1");
  });

  it("row actions are those of the last render", async () => {
    const ran = vi.fn();
    const listOf = (n: number) =>
      defineColumns<Row>([
        { field: "name", type: "string" },
        {
          id: "act",
          type: "actions",
          actions: [{ id: "go", label: "Go", scope: "row", onClick: () => ran(n) }],
        },
      ]);
    const page = render(<Page rows={make(1)} list={listOf(1)} />);
    await settle();
    page.rerender(<Page rows={make(1)} list={listOf(2)} />);
    await settle();
    fireEvent.click(page.getByRole("button", { name: /Go/ }));
    await settle();
    expect(ran.mock.calls).toEqual([[2]]);
    expect(error).not.toHaveBeenCalled();
  });

  it("a column that is gone or new later is said too", async () => {
    for (const list of [
      columns.slice(0, 1),
      [...columns, ...defineColumns<Row>([{ id: "again", field: "name", type: "string" }])],
    ]) {
      error.mockClear();
      const page = render(<Page rows={make(2)} />);
      await settle();
      page.rerender(<Page rows={make(2)} list={list} />);
      await settle();
      expect(error.mock.calls.some(([text]) => String(text).includes("`key`"))).toBe(true);
      cleanup();
    }
  });
});

describe("an adapter and columns that change in one render", () => {
  const sourceOf = (mark: string, list: typeof columns) =>
    new InMemoryAdapter<Row>({ rows: make(3, mark), columns: list, getRowId });
  const Swap = ({
    adapter,
    list,
  }: {
    adapter: InMemoryAdapter<Row>;
    list?: typeof columns | undefined;
  }) => {
    api = useGridApi<Row>({ adapter, getRowId, ...(list && { columns: list }) });
    return <BMesh api={api} aria-label="Rows" />;
  };
  const narrow = defineColumns<Row>([{ field: "name", type: "string" }]);
  const retyped = defineColumns<Row>([
    { field: "name", type: "string" },
    { field: "size", type: "string" },
  ]);

  it.each([
    ["without one column", narrow],
    ["with another type", retyped],
  ])("a schema %s shows the new rows, with one read", async (_, next) => {
    const page = render(<Swap adapter={sourceOf("old", columns)} list={columns} />);
    await settle();
    read.mockClear();
    page.rerender(<Swap adapter={sourceOf("new", next)} list={next} />);
    await settle();
    expect(cell("0")).toBe("new 0");
    expect(read).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    // And back.
    page.rerender(<Swap adapter={sourceOf("back", columns)} list={columns} />);
    await settle();
    expect([cell("0"), cell("2", "size")]).toEqual(["back 0", "2"]);
    expect(error).not.toHaveBeenCalled();
  });

  it("columns that do not fit are left out and said; the new rows show, and fitting columns come later", async () => {
    const page = render(<Swap adapter={sourceOf("old", columns)} list={columns} />);
    await settle();
    read.mockClear();
    const next = sourceOf("new", narrow);
    page.rerender(<Swap adapter={next} list={retyped} />);
    page.rerender(<Swap adapter={next} list={retyped} />);
    await settle();
    expect(cell("0")).toBe("new 0");
    expect(read).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("left out");
    const named = narrow.map((column) => ({ ...column, header: "Who" }));
    page.rerender(<Swap adapter={next} list={named} />);
    await settle();
    expect(texts()).toContain("Who");
    expect(read).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("columns that were left out come back with an adapter that they fit", async () => {
    const page = render(<Swap adapter={sourceOf("old", columns)} list={columns} />);
    await settle();
    // The same list for an adapter that it does not fit.
    page.rerender(<Swap adapter={sourceOf("new", retyped)} list={columns} />);
    await settle();
    expect(cell("0")).toBe("new 0");
    page.rerender(<Swap adapter={sourceOf("back", columns)} list={columns} />);
    await settle();
    expect(cell("0")).toBe("back 0");
    expect(api.getNormalizedColumns().every(({ overlay }) => overlay !== undefined)).toBe(true);
  });

  it("an adapter that hides all its columns shows its first one, with the new rows", async () => {
    const page = render(<Swap adapter={sourceOf("old", columns)} list={columns} />);
    await settle();
    const hidden = columns.map((column) => ({ ...column, hidden: true }));
    page.rerender(<Swap adapter={sourceOf("new", hidden)} list={hidden} />);
    await settle();
    expect(cell("0")).toBe("new 0");
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("what the app restricts still refuses a swap, with or without columns", async () => {
    const scope = { kind: "predicate", predicate: { field: "size", op: "gte", value: 1 } } as const;
    const surface = querySurface<Row>({ filterSlots: { scope } });
    const Scoped = ({ adapter, list }: { adapter: InMemoryAdapter<Row>; list: typeof columns }) => {
      api = useGridApi<Row>({ adapter, getRowId, columns: list, querySurface: surface });
      return <BMesh api={api} aria-label="Rows" />;
    };
    const page = render(<Scoped adapter={sourceOf("old", columns)} list={columns} />);
    await settle();
    read.mockClear();
    // Its rows without the restriction are none that the app wants to show.
    page.rerender(<Scoped adapter={sourceOf("new", narrow)} list={narrow} />);
    await settle();
    expect(cell("1")).toBe("old 1");
    expect(read).not.toHaveBeenCalled();
    expect(String(error.mock.calls[0]![0])).toContain("stays as it was");
  });

  it("the only column that is left was hidden: it shows, with the new rows", async () => {
    const page = render(<Swap adapter={sourceOf("old", columns)} list={columns} />);
    await settle();
    act(() => void api.setColumnVisibility("name", false));
    page.rerender(<Swap adapter={sourceOf("new", narrow)} list={narrow} />);
    await settle();
    expect(cell("0")).toBe("new 0");
    expect(error).not.toHaveBeenCalled();
  });

  it("an adapter that the app set itself stays when only the columns change", async () => {
    const adapter = sourceOf("old", columns);
    const page = render(<Swap adapter={adapter} list={columns} />);
    await settle();
    act(() => void api.setAdapter(sourceOf("own", columns)));
    page.rerender(<Swap adapter={adapter} list={columns.map((c) => ({ ...c, width: 99 }))} />);
    await settle();
    expect(cell("0")).toBe("own 0");
    expect(api.getSnapshot().columnLayout.widths.name).toBe(99);
  });

  it("columns that the app set itself survive a swap of a grid without the option", async () => {
    const page = render(<Swap adapter={sourceOf("old", columns)} />);
    await settle();
    act(() => void api.setColumnOverlays([{ id: "name", header: "Mine" }]));
    page.rerender(<Swap adapter={sourceOf("new", columns)} />);
    await settle();
    expect(cell("0")).toBe("new 0");
    expect(texts()).toContain("Mine");
  });
});
