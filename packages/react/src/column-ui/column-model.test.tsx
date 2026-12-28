// First: it counts the renders of react-dom.
import { readTally, resetTally } from "../__perf__/test-profiler";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeColumns,
  createGrid,
  diffViewState,
  InMemoryAdapter,
  querySurface,
  viewState,
  type ColumnDef,
  type GridApi,
} from "@bmesh/core";
import { linkColumns } from "../../../multi-grid/src/link-columns";
import { BMesh } from "../components/bmesh";
import {
  canMoveColumn,
  columnWidthFacts,
  insertColumnAfter,
  listColumns,
  moveColumn,
  moveColumnTo,
  resetColumns,
  resizeColumn,
  showColumn,
} from "./column-model";
import { useColumnChooser } from "./use-column-chooser";
import { internalOf } from "../internal-api";

interface Row {
  id: string;
  name: string;
  amount: number;
  status: string;
  note: string;
  extra: number;
}

const columns: ColumnDef<Row>[] = [
  { id: "mark", field: "id", type: "string", header: "Mark", system: true },
  { id: "name", field: "name", type: "string", header: "Name", lockVisible: true, pinned: "start" },
  { id: "amount", field: "amount", type: "currency", currency: "EUR", header: "Amount" },
  { id: "status", field: "status", type: "string", header: "Status" },
  { id: "note", field: "note", type: "string", header: "Note" },
  { id: "extra", field: "extra", type: "number", header: "Extra" },
];
const rows = Array.from({ length: 20 }, (_, i) => ({
  id: String(i),
  name: `Name ${i}`,
  amount: i * 100,
  status: "open",
  note: "x",
  extra: i,
}));

const open: { destroy(): void }[] = [];
const makeGrid = async (options: { computed?: boolean } = {}) => {
  const adapter = new InMemoryAdapter<Row>({
    rows,
    columns,
    getRowId: (row) => row.id,
    ...(options.computed && { computedColumns: computeColumns((_, row: Row) => row.extra * 2) }),
  });
  const requests = vi.spyOn(adapter, "getRows");
  const api = createGrid<Row>({
    adapter,
    getRowId: (row) => row.id,
    ...(options.computed && {
      querySurface: querySurface({
        computedColumns: [{ id: "twice", expression: "x", dataType: "number", header: "Twice" }],
      }),
    }),
  });
  open.push(api);
  api.start();
  await act(() => new Promise((done) => setTimeout(done, 30)));
  return { api, requests };
};
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));
const order = (api: GridApi<Row>) => api.getState().columns.order;

afterEach(() => {
  cleanup();
  for (const api of open.splice(0)) api.destroy();
});

describe("T-QS-11 the columns as the chooser and the menu know them", () => {
  it("lists zones in screen order, hidden columns at their place, and no system column", async () => {
    const { api } = await makeGrid();
    api.setColumnPinning("extra", "end");
    api.setColumnVisibility("status", false);
    expect(listColumns(api).map(({ id, zone, visible }) => [id, zone, visible])).toEqual([
      ["name", "start", true],
      ["amount", "main", true],
      ["status", "main", false],
      ["note", "main", true],
      ["extra", "end", true],
    ]);
    expect(listColumns(api)).toBe(listColumns(api));
  });

  it("lockVisible and the last visible column cannot be hidden, in core and in the model", async () => {
    const { api } = await makeGrid();
    expect(api.setColumnVisibility("name", false)).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    expect(showColumn(api, "name", false).ok).toBe(false);
    expect(api.setColumnVisibility("name", true).ok).toBe(true);

    const two = createGrid<Row>({
      adapter: new InMemoryAdapter<Row>({
        rows,
        columns: columns.filter(({ id }) => id === "mark" || id === "note" || id === "extra"),
        getRowId: (row) => row.id,
      }),
      getRowId: (row) => row.id,
    });
    open.push(two);
    expect(showColumn(two, "note", false).ok).toBe(true);
    // The checkbox column does not count: a grid of checkboxes alone shows nothing.
    expect(showColumn(two, "extra", false).ok).toBe(false);
    expect(listColumns(two).find(({ id }) => id === "extra")?.alwaysShown).toBe(true);
  });

  it("T-CR-03, E-160 a column that new items need shows, and says why it cannot be hidden", async () => {
    const { api } = await makeGrid();
    api.setColumnVisibility("note", false);
    internalOf(api)._setDrafts({ count: 1, forcedVisibleColumns: ["note"] });
    const note = () => listColumns(api).find(({ id }) => id === "note");
    expect(note()).toMatchObject({ visible: true, alwaysShown: true, shownForItems: true });
    expect(showColumn(api, "note", false)).toMatchObject({
      ok: false,
      error: { message: "Note (shown while you create items)" },
    });
    expect(api.getState().columns.hidden).toEqual(["note"]);
    internalOf(api)._setDrafts(undefined);
    expect(note()).toMatchObject({ visible: false, alwaysShown: false, shownForItems: false });
  });

  it("the focused cell moves to the neighbour of a column that is hidden", async () => {
    const { api } = await makeGrid();
    api.focusCell("3", "status", true);
    showColumn(api, "status", false);
    expect(api.getSnapshot().focusedCell).toEqual({ rowId: "3", columnId: "note" });
  });
});

describe("T-CP-14 moves", () => {
  it("passes the next column on screen, stops at the ends and at the pin border", async () => {
    const { api } = await makeGrid();
    api.setColumnVisibility("status", false);
    moveColumn(api, "amount", 1);
    expect(order(api)).toEqual(["mark", "name", "status", "note", "amount", "extra"]);
    expect(canMoveColumn(api, "note", -1)).toBe(false); // "name" is pinned, "status" hidden
    expect(canMoveColumn(api, "note", -1, "all")).toBe(true);
    expect(canMoveColumn(api, "extra", 1)).toBe(false);
    expect(canMoveColumn(api, "name", 1)).toBe(false);
    const before = order(api);
    expect(moveColumn(api, "extra", 1).ok).toBe(true);
    expect(order(api)).toBe(before);
    expect(moveColumnTo(api, "amount", "name", "before").ok).toBe(false);
  });
});

describe("T-QS-11 the + inserts after a column", () => {
  it("shows, moves and pins as one change", async () => {
    const { api } = await makeGrid();
    api.setColumnVisibility("extra", false);
    api.setColumnPinning("amount", "end");
    const publications = vi.fn();
    api.subscribe(publications);
    expect(insertColumnAfter(api, "amount", "extra").ok).toBe(true);
    expect(publications).toHaveBeenCalledTimes(1);
    expect(order(api)).toEqual(["mark", "name", "amount", "extra", "status", "note"]);
    expect(api.getSnapshot().columnLayout.visibleEnd.map(({ id }) => id)).toEqual([
      "amount",
      "extra",
    ]);
    expect(insertColumnAfter(api, "amount", "extra").ok).toBe(false);
  });
});

describe("T-CP-13 Narrower and Wider", () => {
  it("steps by 20 px within the limits, and not under the money floor", async () => {
    const { api } = await makeGrid();
    resizeColumn(api, "note", 1);
    expect(api.getState().columns.widths.note).toBe(140);
    resizeColumn(api, "note", -1, { min: 130 });
    expect(api.getState().columns.widths.note).toBe(130);
    expect(columnWidthFacts(api, "note", { min: 130, max: 130 })).toEqual({
      width: 130,
      narrower: 130,
      wider: 130,
    });
    for (let i = 0; i < 20; i += 1) resizeColumn(api, "amount", -1);
    const floor = columnWidthFacts(api, "amount");
    expect(floor.narrower).toBe(floor.width);
    expect(floor.width).toBeGreaterThan(40);
    expect(api.getState().columns.widths.amount).toBe(floor.width);
  });
});

describe("T-FD-03 requests of the column acts", () => {
  it("none asks the adapter, except showing a computed column that nothing used", async () => {
    const { api, requests } = await makeGrid({ computed: true });
    showColumn(api, "twice", false);
    await settle();
    api.setSort([{ field: "note", direction: "asc" }]);
    await settle();
    requests.mockClear();
    showColumn(api, "status", false);
    showColumn(api, "status", true);
    moveColumn(api, "amount", 1);
    resizeColumn(api, "note", 1);
    api.setColumnPinning("note", "end");
    showColumn(api, "status", false);
    insertColumnAfter(api, "amount", "status");
    resetColumns(api, { hidden: ["twice"] });
    await settle();
    expect(requests).toHaveBeenCalledTimes(0);
    insertColumnAfter(api, "amount", "twice");
    await settle();
    expect(requests).toHaveBeenCalledTimes(1);
    showColumn(api, "twice", false);
    await settle();
    expect(requests).toHaveBeenCalledTimes(1);
  });
});

describe("T-LK-03 linked tables", () => {
  it("each act is one change in the other table", async () => {
    const [a, b] = [(await makeGrid()).api, (await makeGrid()).api];
    const unlink = linkColumns([a, b]);
    const changes = vi.fn();
    b.subscribe(changes);
    const once = (act: () => unknown) => {
      changes.mockClear();
      act();
      expect(changes).toHaveBeenCalledTimes(1);
      const [mine, other] = [a.getState().columns, b.getState().columns];
      expect(other).toEqual(mine);
    };
    once(() => showColumn(a, "status", false));
    once(() => insertColumnAfter(a, "note", "status"));
    once(() => moveColumn(a, "amount", 1));
    once(() => resizeColumn(a, "note", 1));
    once(() => resetColumns(a));
    unlink();
  });
});

describe("T-QS-11 useColumnChooser", () => {
  it("searches, says positions and what an act did, and resets", async () => {
    const { api } = await makeGrid();
    const defaults = { hidden: ["extra"] };
    resetColumns(api, defaults);
    const { result } = renderHook(() =>
      useColumnChooser(api, { defaults, isLinked: (id) => id === "note" }),
    );
    expect(result.current).toMatchObject({ total: 5, visibleCount: 4, canReset: false });
    expect(result.current.items[1]).toMatchObject({
      moveLabel: "Move Amount, position 2 of 5",
      canMoveUp: false,
      canMoveDown: true,
      linked: false,
    });
    act(() => void result.current.move("amount", 1));
    expect(result.current.announcement).toBe("Amount moved to position 3 of 5");
    expect(result.current.canReset).toBe(true);
    act(() => void result.current.setVisible("note", false));
    expect(result.current.announcement).toBe("Note is hidden");
    act(() => result.current.setSearch(" NO "));
    expect(result.current.items.map(({ id, linked }) => [id, linked])).toEqual([["note", true]]);
    act(() => void result.current.reset());
    expect(result.current.canReset).toBe(false);
    expect(api.getState().columns.hidden).toEqual(["extra"]);
  });
});

describe("T-RN-08 renders of the column acts", () => {
  const Chooser = ({ api }: { api: GridApi<Row> }) => {
    const { items } = useColumnChooser(api);
    return <output>{items.length}</output>;
  };

  it("mounting the chooser renders nothing of the grid; the rows do not render the chooser", async () => {
    const { api } = await makeGrid();
    render(<BMesh api={api} aria-label="Items" />);
    await settle();
    resetTally();
    const chooser = render(<Chooser api={api} />);
    await settle();
    const { renders } = readTally();
    expect(screen.getByText("5", { selector: "output" })).toBeTruthy();
    expect(Object.keys(renders).filter((name) => name !== "Chooser")).toEqual([]);
    resetTally();
    act(() => void api.focusCell("2", "note"));
    act(() => void api.setSort([{ field: "note", direction: "desc" }]));
    await settle();
    expect(readTally().renders.Chooser ?? 0).toBe(0);
    chooser.unmount();
  });

  it("a change of one column renders each row once, and asks for nothing", async () => {
    const { api, requests } = await makeGrid();
    resetTally();
    render(<BMesh api={api} aria-label="Items" />);
    const count = (): number => document.querySelectorAll('[data-bmesh-row-id][role="row"]').length;
    /** Until `isDone`, and then until nothing was drawn for longer than the grid puts a fill off. */
    const drawn = async (isDone: () => boolean): Promise<void> => {
      for (let i = 0; i < 200 && !isDone(); i += 1) {
        await act(() => new Promise((done) => setTimeout(done, 10)));
      }
      expect(isDone()).toBe(true);
      for (let still = 0; still < 5; still += 1) {
        const { commits } = readTally();
        await act(() => new Promise((done) => setTimeout(done, 40)));
        await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
        if (readTally().commits !== commits) still = -1;
      }
    };
    // The rest of the columns comes once after the mount, when the grid rests: any change puts it off, so
    // on a busy computer it was counted for one of the changes below.
    await drawn(() => {
      const { renders, mounts } = readTally();
      return count() > 0 && renders.VirtualRow! > mounts.VirtualRow!;
    });
    requests.mockClear();
    const rowCount = count();
    const ids = (): string =>
      [...document.querySelectorAll('[data-bmesh-row-id="0"] [data-bmesh-column-id]')]
        .map((cell) => cell.getAttribute("data-bmesh-column-id"))
        .join();
    for (const [name, run, passes, shown] of [
      ["wider", () => resizeColumn(api, "note", 1), 1, "name,mark,amount,status,note,extra"],
      ["move", () => moveColumn(api, "note", 1), 1, "name,mark,amount,status,extra,note"],
      ["pin", () => api.setColumnPinning("note", "end"), 1, "name,mark,amount,status,extra,note"],
      ["hide", () => showColumn(api, "status", false), 1, "name,mark,amount,extra,note"],
      // The column that comes in is drawn in a second pass, as with `setColumnVisibility`.
      [
        "insert",
        () => insertColumnAfter(api, "amount", "status"),
        2,
        "name,mark,amount,status,extra,note",
      ],
    ] as const) {
      resetTally();
      await act(async () => void run());
      await drawn(() => readTally().commits > 0 && ids() === shown);
      expect(readTally().renders.VirtualRow ?? 0, name).toBeLessThanOrEqual(rowCount * passes);
    }
    expect(requests).not.toHaveBeenCalled();
  });
});

describe("T-CP-25 refusals", () => {
  it("are in the words of the grid's messages", async () => {
    const { api } = await makeGrid();
    api.setMessages({
      "bmesh.columns.alwaysShown": "(sempre visível)",
      "bmesh.columns.otherZone": "Outra zona",
      "bmesh.columns.notHidden": "{label} não está oculta",
    });
    const { result } = renderHook(() => useColumnChooser(api));
    act(() => void result.current.setVisible("name", false));
    expect(result.current.announcement).toBe("Name (sempre visível)");
    act(() => void result.current.moveTo("amount", "name", "before"));
    expect(result.current.announcement).toBe("Outra zona");
    expect(insertColumnAfter(api, "note", "extra")).toMatchObject({
      ok: false,
      error: { message: "Extra não está oculta" },
    });
  });
});

describe("T-CP-27 a column that the adapter lacks for now", () => {
  it("keeps its place through a move and an insert, and is no change to reset", async () => {
    const { api } = await makeGrid();
    const { result } = renderHook(() => useColumnChooser(api));
    act(() => {
      api.applyColumnState({ order: ["later", ...order(api)] });
    });
    expect(result.current.canReset).toBe(false);
    expect(result.current.total).toBe(5);
    act(() => void moveColumn(api, "note", -1));
    expect(order(api)).toEqual(["later", "mark", "name", "amount", "note", "status", "extra"]);
    act(() => {
      showColumn(api, "extra", false);
      insertColumnAfter(api, "amount", "extra");
    });
    expect(order(api)).toEqual(["later", "mark", "name", "amount", "extra", "note", "status"]);
  });
});

describe("T-CP-31 a header drag", () => {
  it("keeps the places of hidden columns", async () => {
    const { api } = await makeGrid();
    api.setColumnVisibility("status", false);
    render(<BMesh api={api} aria-label="Items" />);
    await settle();
    const cell = (id: string) =>
      document.querySelector<HTMLElement>(`[role="columnheader"][data-bmesh-column-id="${id}"]`)!;
    for (const [index, id] of ["mark", "name", "amount", "note", "extra"].entries()) {
      cell(id).getBoundingClientRect = () => new DOMRect(index * 100, 0, 100, 30);
    }
    fireEvent.pointerDown(cell("extra"), { clientX: 450, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 210, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 210, pointerId: 1 });
    // "status" is hidden, between amount and note.
    expect(order(api)).toEqual(["mark", "name", "extra", "amount", "status", "note"]);
  });
});

describe("T-CP-33 what holds with views, links and 60 columns", () => {
  const many = Array.from({ length: 57 }, (_, i): ColumnDef<Row> => ({
    id: `x${i}`,
    field: "name",
    type: "string",
    header: `X ${i}`,
  }));
  const plain = columns.filter(({ id }) => ["amount", "status", "note"].includes(id));
  const makeViewGrid = async (over: Partial<ColumnDef<Row>> = {}) => {
    const adapter = new InMemoryAdapter<Row>({
      rows,
      columns: [
        ...plain.map((c) => (c.id === "status" ? ({ ...c, ...over } as ColumnDef<Row>) : c)),
        ...many,
      ],
      getRowId: (row) => row.id,
    });
    const requests = vi.spyOn(adapter, "getRows");
    const api = createGrid<Row>({
      adapter,
      getRowId: (row) => row.id,
      viewState: viewState(),
    });
    open.push(api);
    api.start();
    await settle();
    requests.mockClear();
    return { api, requests };
  };
  const changed = (api: GridApi<Row>) =>
    diffViewState(api.getDefaultViewState()!, api.getViewState()!);

  it("each act is one publication and no request, in linked tables too; and a view gets clean again", async () => {
    const a = await makeViewGrid();
    const b = await makeViewGrid({ lockVisible: true });
    const unlink = linkColumns([a.api, b.api]);
    let published = [0, 0];
    a.api.subscribe(() => void (published[0]! += 1));
    b.api.subscribe(() => void (published[1]! += 1));
    const step = (name: string, run: () => unknown, expected: readonly number[]) => {
      published = [0, 0];
      run();
      expect(published, name).toEqual(expected);
    };
    expect(listColumns(a.api)).toHaveLength(60);
    step("move", () => moveColumn(a.api, "amount", 1), [1, 1]);
    expect(changed(a.api)).toHaveLength(1);
    step("back", () => moveColumn(a.api, "amount", -1), [1, 1]);
    expect(changed(a.api)).toEqual([]);
    step("hide", () => showColumn(a.api, "amount", false), [1, 1]);
    step("insert", () => insertColumnAfter(a.api, "x9", "amount"), [1, 1]);
    step("wider", () => resizeColumn(a.api, "x3", 1), [1, 1]);
    // Locked in the other table: it stays there.
    step("hide a locked one", () => showColumn(a.api, "status", false), [1, 0]);
    expect(b.api.getState().columns.hidden).toEqual([]);
    step("reset", () => resetColumns(a.api), [1, 1]);
    expect(changed(a.api)).toEqual([]);
    await settle();
    expect(a.requests).not.toHaveBeenCalled();
    expect(b.requests).not.toHaveBeenCalled();
    unlink();
  });

  it("an auto width takes a step from what is on screen", async () => {
    const { api, requests } = await makeViewGrid();
    api.applyColumnState({ widths: { status: "auto" } });
    const { width, wider } = columnWidthFacts(api, "status");
    expect(wider).toBe(width + 20);
    resizeColumn(api, "status", 1);
    expect(api.getState().columns.widths.status).toBe(wider);
    await settle();
    expect(requests).not.toHaveBeenCalled();
  });

  it("a column that its definition pins can go to the other side and back", async () => {
    const { api } = await makeViewGrid({ pinned: "start" });
    const status = () => listColumns(api).find(({ id }) => id === "status");
    api.setColumnPinning("status", "end");
    expect(status()).toMatchObject({ zone: "end", pinnedByDefinition: true });
    api.setColumnPinning("status", "start");
    expect(status()?.zone).toBe("start");
  });
});
