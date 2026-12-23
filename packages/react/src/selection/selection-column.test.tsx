// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import {
  childRows,
  deferredLive,
  InMemoryAdapter,
  interactionOf,
  viewState,
  type Adapter,
  type GridApi,
} from "@bmesh/core";
import { Profiler, StrictMode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import type { BMeshChromeProps } from "../types/bmesh-props";
import { SELECTION_COLUMN_ID, selectionColumn } from "./selection-column";

interface Row {
  id: string;
  name: string;
  ccy: string;
}
type Options = Partial<UseGridApiOptions<Row>>;

let viewport: ViewportStub;
beforeAll(() => {
  viewport = stubViewportSize();
});
afterAll(() => viewport.restore());
afterEach(cleanup);

const settle = (ms = 60) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    name: `Item ${i}`,
    ccy: i % 2 ? "EUR" : "GBP",
  }));
const getRowId = (row: Row) => row.id;

const makeAdapter = (rows: readonly Row[], over: Partial<Adapter<Row>> = {}) => {
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "name", field: "name", type: "string", header: "Name", pinned: "start" },
      { id: "ccy", field: "ccy", type: "string", header: "Currency" },
    ],
    getRowId,
  });
  const adapter: Adapter<Row> = {
    capabilities: { ...inner.capabilities, ...over.capabilities },
    columns: inner.columns,
    getRows: (query, ctx) => inner.getRows(query, ctx),
    ...(over.getChildren ? { getChildren: over.getChildren } : {}),
    ...(over.childCount ? { childCount: over.childCount } : {}),
    subscribe: (observer) => inner.subscribe!(observer),
  };
  return { adapter, setRows: (next: readonly Row[]) => inner.setData(next) };
};

const mount = async (
  options: Options & { count?: number; from?: Partial<Adapter<Row>>; strict?: boolean } = {},
  slots: Partial<BMeshChromeProps<Row>> = {},
) => {
  const { count = 10, from, strict, ...rest } = options;
  const { adapter, setRows } = makeAdapter(makeRows(count), from);
  let api!: GridApi<Row>;
  let commits = 0;
  const App = () => {
    api = useGridApi<Row>({ adapter, getRowId, columns: [selectionColumn()], ...rest });
    return (
      <Profiler id="grid" onRender={() => void (commits += 1)}>
        <BMesh api={api} aria-label="Items" {...slots} />
      </Profiler>
    );
  };
  const view = render(strict ? <StrictMode children={<App />} /> : <App />);
  await settle();
  return { api, setRows, view, commits: () => commits };
};

const q = <T extends Element = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector);
const cell = (id: string) => q(`[data-bmesh-row-id="${id}"] [data-bmesh-column-type="selection"]`)!;
const box = (id: string) => cell(id).querySelector("input")!;
const headerCell = () => q('[role="columnheader"][data-bmesh-column-type="selection"]')!;
const headerBox = () => headerCell().querySelector("input")!;
const stateOf = (input: HTMLInputElement) =>
  input.indeterminate ? "partial" : input.checked ? "all" : "none";
const click = async (element: Element, init: MouseEventInit = {}) => {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  });
  await settle(5);
};
const press = async (element: Element, key: string, init: KeyboardEventInit = {}) => {
  await act(async () => {
    (element as HTMLElement).focus();
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle(5);
};
const groupRows = () => [...document.querySelectorAll<HTMLElement>(".bmesh-group-row")];
const groupBox = (index: number) => groupRows()[index]!.querySelector("input")!;
const grouped = { initialState: { groupBy: [{ field: "ccy" }] } as never };

describe("rows", () => {
  it("T-SL-18 every data row has a checkbox with a name, no other row has one", async () => {
    await mount({ interaction: { rowName: (row) => row.name } });
    expect(document.querySelectorAll(".bmesh-row input")).toHaveLength(10);
    expect(box("r3").getAttribute("aria-label")).toBe("Select Item 3");
    expect(box("r3").tabIndex).toBe(-1);
    expect(document.querySelectorAll('.bmesh [tabindex="0"]')).toHaveLength(1);
  });

  it("T-SL-18 a row without a name of its own, other words, and a name that a patch changes", async () => {
    const { api } = await mount();
    expect(box("r0").getAttribute("aria-label")).toBe("Select item without a reference");
    await act(async () => {
      api.setMessages({ "bmesh.selection.row": "{rowName} auswählen" });
      api.selectRows(["r1"]);
    });
    await settle();
    expect(box("r0").getAttribute("aria-label")).toBe("item without a reference auswählen");
    cleanup();

    const named = await mount({ interaction: { rowName: (row) => row.name } });
    await act(async () =>
      named.setRows(makeRows(10).map((row) => (row.id === "r1" ? { ...row, name: "Rent" } : row))),
    );
    await settle();
    expect(box("r1").getAttribute("aria-label")).toBe("Select Rent");
  });

  it("T-SL-18 child rows and detail rows have none", async () => {
    const { api } = await mount({
      columns: [selectionColumn()],
      childRows: childRows(),
      from: {
        getChildren: async () =>
          ({ ok: true, value: [{ id: "c1", name: "Line", ccy: "GBP" }] }) as never,
        childCount: (row: Row) => (row.id === "r0" ? 1 : 0),
      },
    } as never);
    const lines = () => document.querySelectorAll(".bmesh-child-row");
    await act(async () => void api.toggleChildren("r0"));
    await settle();
    expect(lines()).toHaveLength(1);
    expect(q(".bmesh-child-row input")).toBeNull();
    const line = q(`.bmesh-child-row [data-bmesh-column-id="${SELECTION_COLUMN_ID}"]`)!;
    await click(line);
    await press(line, " ");
    expect(api.getSelectionCount().value).toBe(0);
    expect(box("r0")).not.toBeNull();
  });

  it("T-SL-18 a click on the box or around it, and Space, tick one row; rowClick is not asked", async () => {
    const { api } = await mount({ interaction: { rowClick: "open" } });
    await click(cell("r2"));
    expect(api.getSelection().include.has("r2")).toBe(true);
    expect(box("r2").checked).toBe(true);
    // As a screen reader does it.
    await click(box("r3"));
    expect(box("r3").checked).toBe(true);
    expect(api.isRowSelected("r2")).toBe(true);
    await press(cell("r2"), " ");
    expect(box("r2").checked).toBe(false);
    await click(box("r3"));
    expect(box("r3").checked).toBe(false);
    expect(api.getSelectionCount().value).toBe(0);
  });

  it("T-KB-06 Enter on a checkbox cell opens the row and does not go into the box", async () => {
    const { api } = await mount();
    await press(cell("r2"), "Enter");
    expect(interactionOf(api).getOpenRow()).toBe("r2");
    expect(document.activeElement).toBe(cell("r2"));
    // A screen reader can put the focus on the box: the keys are still those of the grid.
    await press(box("r3"), " ");
    expect(box("r3").checked).toBe(true);
  });

  it("T-SL-19 Shift+click and Shift+Space take the range", async () => {
    const { api } = await mount();
    await click(cell("r1"));
    await click(cell("r4"), { shiftKey: true });
    expect(api.getSelectionCount().value).toBe(4);
    expect(box("r3").checked).toBe(true);
    await press(cell("r2"), " ", { shiftKey: true });
    // toggle-to-target: r4 to r2 take the opposite of r2.
    expect(["r1", "r2", "r3", "r4"].map((id) => box(id).checked)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("T-SL-18 a double click on a box is no double click on the row", async () => {
    await mount();
    const seen = vi.fn();
    q(".bmesh")!.addEventListener("dblclick", seen);
    cell("r1").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(seen).not.toHaveBeenCalled();
    q('[data-bmesh-row-id="r1"] [data-bmesh-column-id="ccy"]')!.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true }),
    );
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("isRowSelectable: a disabled box that no click and no key changes", async () => {
    const { api } = await mount({ interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    expect(box("r1").disabled).toBe(true);
    await click(cell("r1"));
    await click(q('[data-bmesh-row-id="r1"] [data-bmesh-column-id="ccy"]')!);
    await press(cell("r1"), " ");
    await press(cell("r1"), " ", { shiftKey: true });
    expect(api.getSelectionCount().value).toBe(0);
    await click(cell("r2"));
    expect(api.getSelectionCount().value).toBe(1);
    // It is one of the matching rows, and says so.
    await click(headerCell());
    expect(box("r1").checked).toBe(true);
  });

  it("T-CP-08 test ids", async () => {
    await mount({ getTestId: (part) => `items-${part}` });
    expect(headerBox().dataset.testid).toBe("items-select-all");
    expect(box("r2").dataset.testid).toBe("items-row-2-checkbox");
  });

  it("INV-9 a tick renders nothing and writes one row", async () => {
    const { commits } = await mount();
    await click(cell("r5"));
    const before = commits();
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => void records.push(...list));
    observer.observe(q(".bmesh-viewport")!, { attributes: true, subtree: true, childList: true });
    await click(cell("r2"));
    await settle();
    observer.disconnect();
    expect(commits()).toBe(before);
    const rows = records.map(({ target }) =>
      (target as Element).closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    );
    expect([...new Set(rows)]).toEqual(["r2"]);
  });

  it("StrictMode and leaving: one box per row, none after the column goes", async () => {
    const { api } = await mount({ strict: true });
    expect(document.querySelectorAll(".bmesh-row input")).toHaveLength(10);
    await act(async () => void api.setColumnOverlays([]));
    await settle();
    expect(document.querySelectorAll("input")).toHaveLength(0);
  });
});

describe("header", () => {
  it("T-SL-17 all, partial and none against the whole scope", async () => {
    const { api } = await mount({ count: 500 });
    expect(headerBox().getAttribute("aria-label")).toBe("Select all matching rows");
    expect(stateOf(headerBox())).toBe("none");
    await click(headerCell());
    expect(api.getSelection().base).toBe("all");
    expect(api.getSelection().include.size).toBe(0);
    expect(stateOf(headerBox())).toBe("all");
    expect(box("r4").checked).toBe(true);
    await click(cell("r4"));
    expect(stateOf(headerBox())).toBe("partial");
    // A partial one selects all; a full one nothing.
    await click(headerBox());
    expect(stateOf(headerBox())).toBe("all");
    await click(headerBox());
    expect(stateOf(headerBox())).toBe("none");
    expect(api.getSelectionCount().value).toBe(0);
  });

  it("T-SL-17 Space and Enter on the header; Ctrl+A", async () => {
    const { api } = await mount();
    await press(headerCell(), " ");
    expect(stateOf(headerBox())).toBe("all");
    await press(headerCell(), "Enter");
    expect(stateOf(headerBox())).toBe("none");
    await press(cell("r1"), "a", { ctrlKey: true });
    expect(stateOf(headerBox())).toBe("all");
    expect(api.getSelection().base).toBe("all");
  });

  it("T-SL-17 can be left out (R-APP-36): the cell has a name, and its keys do nothing", async () => {
    const { api } = await mount({ columns: [selectionColumn({ header: "none" })] });
    expect(headerCell().querySelector("input")).toBeNull();
    expect(headerCell().textContent).toBe("Selection");
    expect(box("r1")).not.toBeNull();
    await press(headerCell(), " ");
    await press(headerCell(), "Enter");
    await click(headerCell());
    expect(api.getSelectionCount().value).toBe(0);
  });

  it("T-SL-28 disabled with no matching rows, and enabled when there are some again", async () => {
    const { api } = await mount();
    const filter = (value: string | undefined) =>
      act(async () => {
        const predicate = { field: "ccy", op: "eq", value } as never;
        api.setFilter(value === undefined ? undefined : { kind: "predicate", predicate });
      });
    await filter("CHF");
    await settle();
    expect(headerBox().disabled).toBe(true);
    await click(headerCell());
    await press(headerCell(), " ");
    expect(api.getSelection().base).toBe("none");
    await filter(undefined);
    await settle();
    expect(headerBox().disabled).toBe(false);
  });

  it("T-SL-28 an estimate of 0 disables nothing", async () => {
    const inner = makeAdapter(makeRows(10)).adapter;
    await mount({
      from: { capabilities: { ...inner.capabilities, totalCount: "approximate" } },
    });
    expect(headerBox().disabled).toBe(false);
  });

  it("T-SL-06 a filter change that narrows the selection shows in the header", async () => {
    const { api } = await mount();
    await click(headerCell());
    await act(async () => {
      const predicate = { field: "ccy", op: "eq", value: "GBP" } as never;
      api.setFilter({ kind: "predicate", predicate });
    });
    await settle();
    expect(api.getSelection().base).toBe("none");
    expect(stateOf(headerBox())).toBe("none");
    expect(box("r0").checked).toBe(false);
  });

  it("E-149 live rows after a select-all: at once, and while they wait (deferredLive)", async () => {
    const withNew = [{ id: "n1", name: "New", ccy: "GBP" }, ...makeRows(10)];
    const now = await mount();
    await click(headerCell());
    await act(async () => now.setRows(withNew));
    await settle();
    expect(stateOf(headerBox())).toBe("all");
    expect(box("n1").checked).toBe(true);
    cleanup();

    const later = await mount({ live: deferredLive() });
    await click(headerCell());
    await click(cell("r1"));
    await act(async () => later.setRows(withNew));
    await settle();
    expect(later.api.getSnapshot().live?.pendingCount).toBe(1);
    expect(stateOf(headerBox())).toBe("partial");
    await click(headerBox());
    expect(stateOf(headerBox())).toBe("all");
    expect(later.api.getSelection().base).toBe("all");
  });

  it("INV-23 an adapter that cannot select all rows gets a box for the loaded ones", async () => {
    const inner = makeAdapter(makeRows(10)).adapter;
    const { api } = await mount({
      count: 5_000,
      from: { capabilities: { ...inner.capabilities, selectAllAcrossPages: false } },
    });
    expect(headerBox().getAttribute("aria-label")).toBe("Select the loaded rows");
    await click(headerCell());
    const { base, include } = api.getSelection();
    expect(base).toBe("none");
    // The loaded ones, of which only some are drawn.
    expect([...include.keys()]).toEqual(api.getLoadedRowIds());
    expect(include.size).toBeGreaterThan(api.getSnapshot().rows.length);
    expect(include.size).toBeLessThan(5_000);
    expect(stateOf(headerBox())).toBe("all");
    await click(cell("r1"));
    expect(stateOf(headerBox())).toBe("partial");
    await click(headerCell());
    await click(headerCell());
    expect(api.getSelection().include.size).toBe(0);
    expect(stateOf(headerBox())).toBe("none");
  });
});

describe("groups", () => {
  it("T-GT-11, T-SL-30 three states; a partial group is selected whole", async () => {
    const { api } = await mount(grouped);
    expect(groupBox(0).getAttribute("aria-label")).toBe("Select the 5 items in Currency EUR");
    expect(stateOf(groupBox(0))).toBe("none");
    await click(groupBox(0).parentElement!);
    expect(stateOf(groupBox(0))).toBe("all");
    expect(stateOf(headerBox())).toBe("partial");
    await act(async () => void api.toggleGroup(groupRows()[0]!.dataset.bmeshRowId!));
    await settle();
    expect(box("r1").checked).toBe(true);
    await click(cell("r1"));
    expect(stateOf(groupBox(0))).toBe("partial");
    await click(groupBox(0));
    expect(stateOf(groupBox(0))).toBe("all");
    expect(box("r1").checked).toBe(true);
    // Space, from any cell of the group row.
    await press(groupRows()[0]!.querySelector('[role="gridcell"]')!, " ");
    expect(stateOf(groupBox(0))).toBe("none");
    expect(groupRows()[0]!.getAttribute("aria-expanded")).toBe("true");
  });

  it("T-SL-30 invert-stored: a partial group that was ticked is deselected (E-166)", async () => {
    const { api } = await mount({
      ...grouped,
      selectionPolicy: { groupToggleFromPartial: "invert-stored" },
    });
    await click(groupBox(0));
    await act(async () => void api.toggleGroup(groupRows()[0]!.dataset.bmeshRowId!));
    await settle();
    await click(cell("r1"));
    expect(stateOf(groupBox(0))).toBe("partial");
    await click(groupBox(0));
    expect(stateOf(groupBox(0))).toBe("none");
  });

  it("T-GT-10 renderGroupRow: checkboxProps is the place of the box", async () => {
    await mount(grouped, {
      renderGroupRow: ({ label, checkboxProps }) => (
        <>
          <span {...checkboxProps} /> {label}
        </>
      ),
    });
    await click(groupBox(1));
    expect(stateOf(groupBox(1))).toBe("all");
    expect(stateOf(groupBox(0))).toBe("none");
  });
});

describe("not a column like the others", () => {
  it("is the first one, whatever the order says, and in no view", async () => {
    const { api } = await mount({ viewState: viewState() });
    const ids = () => api.getSnapshot().columnLayout.visibleStart.map(({ id }) => id);
    expect(ids()).toEqual([SELECTION_COLUMN_ID, "name"]);
    expect(api.getSnapshot().columnLayout.widths[SELECTION_COLUMN_ID]).toBe(40);
    await act(async () => void api.setColumnOrder(["ccy", "name", SELECTION_COLUMN_ID]));
    expect(ids()).toEqual([SELECTION_COLUMN_ID, "name"]);
    expect(JSON.stringify(api.getViewState())).not.toContain(SELECTION_COLUMN_ID);
    await act(async () => void api.resetViewState());
    expect(ids()).toEqual([SELECTION_COLUMN_ID, "name"]);
  });

  it("has no resize handle, no menu, no filter, no sort and no place for a drop", async () => {
    const { api } = await mount(
      {},
      {
        renderColumnHeaderControls: ({ column }) => <b data-menu={column.id} />,
        renderColumnFilterControl: ({ column }) => <i data-filter={column.id} />,
      },
    );
    expect(q('[data-menu="name"]')).not.toBeNull();
    expect(headerCell().querySelector("b,i,[role=separator]")).toBeNull();
    expect(headerCell().hasAttribute("data-bmesh-reorder-zone")).toBe(false);
    await click(headerCell());
    expect(api.getState().sort ?? []).toEqual([]);
  });

  it("is in no copy and no export", async () => {
    const { api } = await mount();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const copy = () => press(cell("r1"), "c", { ctrlKey: true });
    await act(async () =>
      api.setCellRanges([
        {
          anchor: { rowId: "r1", columnId: SELECTION_COLUMN_ID },
          focus: { rowId: "r2", columnId: "ccy" },
        },
      ]),
    );
    await copy();
    expect(writeText).toHaveBeenLastCalledWith("Item 1\tEUR\r\nItem 2\tGBP");
    await act(async () => api.setCellRanges([]));
    await copy();
    expect(writeText).toHaveBeenCalledTimes(1); // a checkbox alone leaves the clipboard as it is
    vi.unstubAllGlobals();
    const file = await api.exportData({ format: "csv", scope: "loaded" });
    expect(file.ok && String(file.value.content).split(/\r?\n/)[0]).toBe("Name,Currency");
  });
});
