import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { startTransition, Suspense, use, useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { interactionOf, Sel } from "@bmesh/core";
import type {
  GridApi,
  GridSnapshot,
  GroupRow,
  NormalizedColumn,
  RangeSelection,
  SelectRowsOptions,
} from "@bmesh/core";
import { useGridInteractions } from "./use-grid-interactions";
import { getVisibleColumnIds } from "./visible-cell-navigation";
import { prng, ROW, Server, type Item } from "../../../core/src/fetch/soak.harness";
import {
  domProblems,
  focusedRow,
  mountView,
  stubLayout,
  type View,
  type ViewConfig,
} from "../components/soak.harness";

interface Row {
  id: string;
  amount: number;
}

const column = (id: string, copyable = true): NormalizedColumn<Row> => ({
  kind: "schema",
  id,
  column: { id, type: "string", field: "id" },
  copyable,
});

const baseSnapshot = (): GridSnapshot<Row> => ({
  queryState: { kind: "success", viewQueryKey: "q", fetchedAt: 0 },
  rows: [
    { kind: "data", rowId: "r1", row: { id: "r1", amount: 1 } },
    { kind: "data", rowId: "r2", row: { id: "r2", amount: 2 } },
    { kind: "data", rowId: "r3", row: { id: "r3", amount: 3 } },
  ],
  rowsStartIndex: 0,
  rowIdByIndex: ["r1", "r2", "r3"],
  pinnedTop: [],
  pinnedBottom: [],
  totalCount: 3,
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 64,
    containerWidth: 500,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [column("id")],
    visibleMain: [column("amount")],
    visibleEnd: [column("actions", false)],
    hidden: [],
    widths: {},
    totalWidth: 300,
  },
  highlights: new Map(),
  selection: Sel.fromIds([]),
  focusedCell: { rowId: "r1", columnId: "id" },
});

const makeApi = (initialSnapshot: GridSnapshot<Row> = baseSnapshot()) => {
  let snapshot = initialSnapshot;
  let expandedDetail = new Set(
    initialSnapshot.rows.filter((row) => row.kind === "detail").map((row) => row.parentRowId),
  );
  const api = {
    getSnapshot: () => snapshot,
    getState: vi.fn(() => ({ expandedDetail: [...expandedDetail] })),
    selectRows: vi.fn((ids: readonly string[], o: SelectRowsOptions = {}) => {
      const kept = o.replace ? [] : [...snapshot.selection.include.keys()];
      const selectionAnchorId = o.anchorId ?? ids[ids.length - 1];
      snapshot = {
        ...snapshot,
        selection: Sel.fromIds([...kept, ...ids]),
        ...(selectionAnchorId !== undefined ? { selectionAnchorId } : {}),
      };
    }),
    deselectRows: vi.fn((ids: readonly string[]) => {
      snapshot = { ...snapshot, selection: Sel.removeIds(snapshot.selection, ids) };
    }),
    clearSelection: vi.fn(() => {
      snapshot = { ...snapshot, selection: Sel.fromIds([]) };
    }),
    isRowSelected: (rowId: string) => Sel.isSelected(snapshot.selection, rowId, null),
    setCellRanges: vi.fn((cellRanges: readonly RangeSelection[]) => {
      snapshot = { ...snapshot, cellRanges };
    }),
    focusCell: vi.fn((rowId: string, columnId?: string) => {
      if (columnId !== undefined) snapshot = { ...snapshot, focusedCell: { rowId, columnId } };
      return { ok: true, value: undefined };
    }),
    getLoadedRowIds: () =>
      snapshot.rows.length === 0
        ? snapshot.rowIdByIndex
        : snapshot.rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : [])),
    getRenderRow: vi.fn((rowId: string) => snapshot.rows.find((row) => row.rowId === rowId)),
    _parentGroupId: () => undefined,
    _displayRows: () => ({
      size: () => snapshot.rowIdByIndex.length,
      indexOf(rowId: string) {
        const index = snapshot.rowIdByIndex.indexOf(rowId);
        return index < 0 ? undefined : index;
      },
      rowAt: (index: number) => snapshot.rows[index],
    }),
    toggleGroup: vi.fn((rowId: string) => {
      snapshot = {
        ...snapshot,
        rows: snapshot.rows.map((row) =>
          row.rowId === rowId && row.kind === "group" ? { ...row, expanded: !row.expanded } : row,
        ),
      };
      return { ok: true, value: undefined };
    }),
    toggleDetail: vi.fn((rowId: string) => {
      if (expandedDetail.has(rowId)) {
        expandedDetail.delete(rowId);
        snapshot = {
          ...snapshot,
          rows: snapshot.rows.filter(
            (row) => !(row.kind === "detail" && row.parentRowId === rowId),
          ),
        };
      } else {
        const parentIndex = snapshot.rows.findIndex(
          (row) => row.kind === "data" && row.rowId === rowId,
        );
        const parent = snapshot.rows[parentIndex];
        if (parentIndex === -1 || parent?.kind !== "data") {
          return { ok: false, error: { kind: "validation", message: "Missing detail parent" } };
        }
        expandedDetail.add(rowId);
        snapshot = {
          ...snapshot,
          rows: [
            ...snapshot.rows.slice(0, parentIndex + 1),
            { kind: "detail", rowId: `detail:${rowId}`, parentRowId: rowId, row: parent.row },
            ...snapshot.rows.slice(parentIndex + 1),
          ],
        };
      }
      snapshot = { ...snapshot, rowIdByIndex: snapshot.rows.map((row) => row.rowId) };
      return { ok: true, value: undefined };
    }),
    getFormattedCellValue: vi.fn((rowId: string, columnId: string) => `${rowId}:${columnId}`),
    getCapabilities: vi.fn(() => ({ selectAllAcrossPages: true })),
    selectAllMatching: vi.fn(() => {
      snapshot = {
        ...snapshot,
        selection: Sel.selectAll(Sel.empty({}, [])),
      };
      return { ok: true, value: undefined };
    }),
    _notifyRowClick: vi.fn(),
  } as unknown as GridApi<Row>;
  return { api, getSnapshot: () => snapshot };
};

const Harness = ({
  api,
  onAnnounce,
  hasDetailRows,
  extraRowId,
}: {
  api: GridApi<Row>;
  onAnnounce?: (message: string) => void;
  hasDetailRows?: boolean;
  extraRowId?: string;
}) => {
  const interactions = useGridInteractions(api, {
    ...(onAnnounce ? { onAnnounce } : {}),
    ...(hasDetailRows ? { hasDetailRows } : {}),
  });
  return (
    <div data-testid="viewport" onKeyDown={interactions.onViewportKeyDown}>
      <div data-testid="row-r2" onClick={(event) => interactions.onRowClick("r2", event)} />
      {extraRowId !== undefined ? (
        <div
          data-testid={`row-${extraRowId}`}
          onClick={(event) => interactions.onRowClick(extraRowId, event)}
        />
      ) : null}
      <div
        data-testid="cell-r1-id"
        onPointerDown={(event) =>
          interactions.onCellPointerDown({ rowId: "r1", columnId: "id" }, event)
        }
        onPointerMove={(event) =>
          interactions.onCellPointerMove({ rowId: "r1", columnId: "id" }, event)
        }
        onPointerUp={(event) =>
          interactions.onCellPointerUp({ rowId: "r1", columnId: "id" }, event)
        }
      />
      <div
        data-testid="cell-r2-amount"
        onPointerMove={(event) =>
          interactions.onCellPointerMove({ rowId: "r2", columnId: "amount" }, event)
        }
        onPointerUp={(event) =>
          interactions.onCellPointerUp({ rowId: "r2", columnId: "amount" }, event)
        }
      />
    </div>
  );
};

const originalClipboard = Object.getOwnPropertyDescriptor(Navigator.prototype, "clipboard");

afterEach(() => {
  cleanup();
  if (originalClipboard) {
    Object.defineProperty(Navigator.prototype, "clipboard", originalClipboard);
  } else {
    Reflect.deleteProperty(Navigator.prototype, "clipboard");
  }
});

describe("useGridInteractions", () => {
  it("expands and collapses focused group rows with ArrowRight and ArrowLeft", () => {
    const group: GroupRow<Row> = {
      kind: "group",
      id: 'group:id:string:"open"',
      level: 0,
      field: "id",
      key: "open",
      path: [{ field: "id", key: "open" }],
      rowCount: 3,
      aggregations: {},
    };
    const { api, getSnapshot } = makeApi({
      ...baseSnapshot(),
      rows: [{ kind: "group", rowId: group.id, group, expanded: false }],
      rowIdByIndex: [group.id],
      focusedCell: { rowId: group.id, columnId: "id" },
    });
    render(<Harness api={api} />);
    const viewport = screen.getByTestId("viewport");

    fireEvent.keyDown(viewport, { key: "ArrowRight" });
    expect(api.toggleGroup).toHaveBeenLastCalledWith(group.id);
    expect(getSnapshot().rows[0]).toMatchObject({ kind: "group", expanded: true });

    fireEvent.keyDown(viewport, { key: "ArrowLeft" });
    expect(api.toggleGroup).toHaveBeenCalledTimes(2);
    expect(getSnapshot().rows[0]).toMatchObject({ kind: "group", expanded: false });
  });

  it("expands and collapses focused data-row detail with ArrowRight and ArrowLeft", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} hasDetailRows />);
    const viewport = screen.getByTestId("viewport");
    const detailApi = api as GridApi<Row> & {
      toggleDetail: ReturnType<typeof vi.fn>;
    };

    fireEvent.keyDown(viewport, { key: "ArrowRight" });
    expect(detailApi.toggleDetail).toHaveBeenLastCalledWith("r1");
    expect(getSnapshot().rows[1]).toMatchObject({
      kind: "detail",
      rowId: "detail:r1",
      parentRowId: "r1",
    });
    expect(api.focusCell).not.toHaveBeenCalled();

    fireEvent.keyDown(viewport, { key: "ArrowLeft" });
    expect(detailApi.toggleDetail).toHaveBeenCalledTimes(2);
    expect(getSnapshot().rows.map((row) => row.rowId)).toEqual(["r1", "r2", "r3"]);
  });

  it("moves focus with arrow keys and extends ranges with Shift+Arrow", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "ArrowRight" });
    expect(api.focusCell).toHaveBeenLastCalledWith("r1", "amount");

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "ArrowDown", shiftKey: true });
    expect(getSnapshot()).toMatchObject({
      cellRanges: [
        { anchor: { rowId: "r1", columnId: "amount" }, focus: { rowId: "r2", columnId: "amount" } },
      ],
    });
    expect(api.focusCell).toHaveBeenLastCalledWith("r2", "amount");
  });

  it("selects loaded rows with Ctrl+A and clears ranges before rows with Escape", () => {
    const { api, getSnapshot } = makeApi();
    vi.mocked(api.getCapabilities).mockReturnValue({ selectAllAcrossPages: false } as never);
    render(<Harness api={api} />);
    const viewport = screen.getByTestId("viewport");

    fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
    expect([...getSnapshot().selection.include.keys()]).toEqual(["r1", "r2", "r3"]);

    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect(getSnapshot().cellRanges).toEqual([]);
    expect([...getSnapshot().selection.include.keys()]).toEqual(["r1", "r2", "r3"]);

    // D-22 default `escape: "clear-range"`: Escape never clears the row selection.
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect([...getSnapshot().selection.include.keys()]).toEqual(["r1", "r2", "r3"]);
  });

  it("Ctrl/Cmd+A selects every matching row in one step (§8.4.11)", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "a", ctrlKey: true });
    expect(getSnapshot().selection.base).toBe("all");
    expect(api.selectAllMatching).toHaveBeenCalledTimes(1);
  });

  it("Ctrl/Cmd+A selects the loaded rows without the selectAllAcrossPages capability", () => {
    const { api, getSnapshot } = makeApi();
    (api.getCapabilities as ReturnType<typeof vi.fn>).mockReturnValue({
      selectAllAcrossPages: false,
    });
    render(<Harness api={api} />);
    const viewport = screen.getByTestId("viewport");

    fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
    expect(getSnapshot().selection.base).toBe("none");

    fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
    expect(getSnapshot().selection.base).toBe("none");
    expect(api.selectAllMatching).not.toHaveBeenCalled();
  });

  it("skips detail rows for Ctrl+A and keyboard range navigation", () => {
    const { api, getSnapshot } = makeApi({
      ...baseSnapshot(),
      rows: [
        { kind: "data", rowId: "r1", row: { id: "r1", amount: 1 } },
        { kind: "detail", rowId: "detail:r1", parentRowId: "r1", row: { id: "r1", amount: 1 } },
        { kind: "data", rowId: "r2", row: { id: "r2", amount: 2 } },
      ],
      rowIdByIndex: ["r1", "detail:r1", "r2"],
    });
    vi.mocked(api.getCapabilities).mockReturnValue({ selectAllAcrossPages: false } as never);
    render(<Harness api={api} hasDetailRows />);
    const viewport = screen.getByTestId("viewport");

    fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
    expect([...getSnapshot().selection.include.keys()]).toEqual(["r1", "r2"]);

    fireEvent.keyDown(viewport, { key: "ArrowDown", shiftKey: true });
    expect(getSnapshot()).toMatchObject({
      cellRanges: [
        { anchor: { rowId: "r1", columnId: "id" }, focus: { rowId: "r2", columnId: "id" } },
      ],
    });
    expect(api.focusCell).toHaveBeenLastCalledWith("r2", "id");
  });

  it("updates row selection from click modifiers", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} />);
    const row = screen.getByTestId("row-r2");

    fireEvent.click(row);
    expect([...getSnapshot().selection.include.keys()]).toEqual(["r2"]);

    fireEvent.click(row, { ctrlKey: true });
    expect([...getSnapshot().selection.include.keys()]).toEqual([]);
  });

  it("commits a dragged pointer range after crossing the movement threshold", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} />);

    fireEvent.pointerDown(screen.getByTestId("cell-r1-id"), {
      clientX: 0,
      clientY: 0,
      pointerType: "mouse",
    });
    fireEvent.pointerMove(screen.getByTestId("cell-r2-amount"), {
      clientX: 8,
      clientY: 0,
      pointerType: "mouse",
    });
    fireEvent.pointerUp(screen.getByTestId("cell-r2-amount"), {
      clientX: 8,
      clientY: 0,
      pointerType: "mouse",
    });

    expect(getSnapshot().cellRanges).toEqual([
      { anchor: { rowId: "r1", columnId: "id" }, focus: { rowId: "r2", columnId: "amount" } },
    ]);
  });

  it("writes TSV for Ctrl+C when a range is selected", async () => {
    const { api } = makeApi();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(Navigator.prototype, "clipboard", {
      configurable: true,
      get: () => ({ writeText }),
    });
    const announce = vi.fn();
    render(<Harness api={api} onAnnounce={announce} />);
    const viewport = screen.getByTestId("viewport");

    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(viewport, { key: "c", ctrlKey: true });
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledWith("r1:id\tr1:amount");
    expect(announce).toHaveBeenCalledWith("Copied 2 cells");
  });

  it("does not announce a copy that resolves after unmount (INV-13)", async () => {
    const { api } = makeApi();
    let resolveWrite: () => void = () => {};
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );
    Object.defineProperty(Navigator.prototype, "clipboard", {
      configurable: true,
      get: () => ({ writeText }),
    });
    const announce = vi.fn();
    const { unmount } = render(<Harness api={api} onAnnounce={announce} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "c", ctrlKey: true });
    expect(writeText).toHaveBeenCalledTimes(1);
    unmount();
    resolveWrite();
    await Promise.resolve();
    await Promise.resolve();

    expect(announce).not.toHaveBeenCalled();
  });

  it("swallows a rejected clipboard write without an unhandled rejection", async () => {
    const { api } = makeApi();
    const writeText = vi.fn(() => Promise.reject(new Error("denied")));
    Object.defineProperty(Navigator.prototype, "clipboard", {
      configurable: true,
      get: () => ({ writeText }),
    });
    const announce = vi.fn();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    render(<Harness api={api} onAnnounce={announce} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "c", ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", unhandled);

    expect(announce).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("announces skipped detail rows when copying a mixed range", async () => {
    const { api } = makeApi({
      ...baseSnapshot(),
      messages: {
        "grid.copiedCellsWithSkipped": "{cellCount} cells copied; {skippedRowCount} rows omitted",
      },
      rows: [
        { kind: "data", rowId: "r1", row: { id: "r1", amount: 1 } },
        { kind: "detail", rowId: "detail:r1", parentRowId: "r1", row: { id: "r1", amount: 1 } },
        { kind: "data", rowId: "r2", row: { id: "r2", amount: 2 } },
      ],
      rowIdByIndex: ["r1", "detail:r1", "r2"],
      selection: Sel.fromIds([]),
      cellRanges: [
        { anchor: { rowId: "r1", columnId: "id" }, focus: { rowId: "r2", columnId: "amount" } },
      ],
    });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(Navigator.prototype, "clipboard", {
      configurable: true,
      get: () => ({ writeText }),
    });
    const announce = vi.fn();
    render(<Harness api={api} onAnnounce={announce} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "c", ctrlKey: true });
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledWith("r1:id\tr1:amount\r\nr2:id\tr2:amount");
    expect(announce).toHaveBeenCalledWith("4 cells copied; 1 rows omitted");
  });

  it("announces Ctrl+C with no focused cell or range selected", () => {
    const snapshot = baseSnapshot();
    delete snapshot.focusedCell;
    const { api } = makeApi(snapshot);
    const announce = vi.fn();
    render(<Harness api={api} onAnnounce={announce} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "c", ctrlKey: true });

    expect(announce).toHaveBeenCalledWith("Nothing selected to copy.");
  });

  it("announces through the committed options, not those of a render React discards (R-NFR-05)", async () => {
    const snapshot = baseSnapshot();
    delete snapshot.focusedCell;
    const { api } = makeApi(snapshot);
    const committed = vi.fn();
    const discarded = vi.fn();
    const never = new Promise<never>(() => {});
    const Hang = () => use(never);
    let next!: () => void;
    const Host = () => {
      const [suspended, setSuspended] = useState(false);
      next = () => startTransition(() => setSuspended(true));
      return (
        <Suspense>
          <Harness api={api} onAnnounce={suspended ? discarded : committed} />
          {suspended ? <Hang /> : null}
        </Suspense>
      );
    };
    render(<Host />);
    await act(async () => next());

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "c", ctrlKey: true });

    expect(discarded).not.toHaveBeenCalled();
    expect(committed).toHaveBeenCalledWith("Nothing selected to copy.");
  });

  it("emits a cell context-menu event on Shift+F10 at the focused cell", () => {
    const { api } = makeApi();
    const notify = vi.fn(() => false);
    (api as unknown as { _notifyContextMenu: typeof notify })._notifyContextMenu = notify;
    render(<Harness api={api} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "F10", shiftKey: true });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ target: "cell", rowId: "r1", columnId: "id" }),
    );
  });

  it("emits a cell context-menu event on the ContextMenu key", () => {
    const { api } = makeApi();
    const notify = vi.fn(() => false);
    (api as unknown as { _notifyContextMenu: typeof notify })._notifyContextMenu = notify;
    render(<Harness api={api} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "ContextMenu" });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ target: "cell", rowId: "r1" }));
  });

  it("anchors the keyboard context menu to the focused row's cell, not the first row's", () => {
    const snapshot = baseSnapshot();
    // Use a column id that requires CSS escaping and focus the second row.
    snapshot.columnLayout.visibleStart = [column("id:1")];
    snapshot.focusedCell = { rowId: "r2", columnId: "id:1" };
    const { api } = makeApi(snapshot);
    const notify = vi.fn(() => false);
    (api as unknown as { _notifyContextMenu: typeof notify })._notifyContextMenu = notify;

    const rectFor = (id: string): DOMRect =>
      ({
        left: id === "r2-cell" ? 200 : 10,
        bottom: id === "r2-cell" ? 240 : 40,
        width: 80,
        height: 32,
      }) as DOMRect;

    const ScopedHarness = () => {
      const interactions = useGridInteractions(api);
      return (
        <div data-testid="viewport" onKeyDown={interactions.onViewportKeyDown}>
          <div data-bmesh-row-id="r1">
            <div
              data-bmesh-column-id="id:1"
              ref={(el) => {
                if (el) el.getBoundingClientRect = () => rectFor("r1-cell");
              }}
            />
          </div>
          <div data-bmesh-row-id="r2">
            <div
              data-bmesh-column-id="id:1"
              ref={(el) => {
                if (el) el.getBoundingClientRect = () => rectFor("r2-cell");
              }}
            />
          </div>
        </div>
      );
    };

    render(<ScopedHarness />);
    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "F10", shiftKey: true });

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "cell",
        rowId: "r2",
        columnId: "id:1",
        anchor: { x: 200, y: 240, width: 80, height: 32 },
      }),
    );
  });

  it("does not handle keyboard navigation from interactive descendants", () => {
    const { api } = makeApi();
    const InteractiveHarness = () => {
      const interactions = useGridInteractions(api);
      return (
        <div data-testid="viewport" onKeyDown={interactions.onViewportKeyDown}>
          <input data-testid="cell-input" />
        </div>
      );
    };
    render(<InteractiveHarness />);

    fireEvent.keyDown(screen.getByTestId("cell-input"), { key: "ArrowRight" });

    expect(api.focusCell).not.toHaveBeenCalled();
  });
});

const config: ViewConfig = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 100,
  rows: 200,
  regions: 1,
  accounts: 1,
  faults: false,
  renderer: false,
};
const open = async (count: number, over: Partial<ViewConfig> = {}): Promise<View> => {
  const server = new Server(prng(1));
  server.rows = Array.from(
    { length: count },
    (_, i): Item => ({
      id: `r${i}`,
      region: "R0",
      account: "A0",
      desk: null,
      n: i,
      v: 0,
      pos: i,
    }),
  );
  return mountView({ ...config, ...over }, server);
};
const focusOn = (view: View, rowId: string): void =>
  act(() =>
    view.container
      .querySelector<HTMLElement>(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="n"]`)!
      .focus(),
  );
const scrollTo = async (view: View, index: number): Promise<void> => {
  act(() => void view.api.setViewport({ scrollTop: index * ROW }));
  await view.rest();
};

describe("focus of a row that is scrolled away (second review)", () => {
  let restoreLayout: (() => void) | undefined;
  beforeAll(() => {
    restoreLayout = stubLayout();
    // happy-dom does not parse escaped attribute selectors.
    vi.stubGlobal("CSS", { escape: (value: string) => value });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    restoreLayout?.();
  });

  it("T-KB-19 an invalidate while the focused row is scrolled away: DOM and grid agree on the focus", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    await scrollTo(view, 60);
    expect(focusedRow()).toBe("r5");
    act(() => void view.api.invalidate("server push"));
    await view.rest();
    expect(document.activeElement).not.toBe(document.body);
    expect(focusedRow()).toBe(view.api.getSnapshot().focusedCell?.rowId);
    expect(domProblems(view)).toEqual([]);
  });

  it("T-KB-19 a reset while the focused row is scrolled away: DOM and grid agree on the focus", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    await scrollTo(view, 60);
    act(() => void view.api.refresh({ mode: "reset" }));
    await view.rest();
    expect(document.activeElement).not.toBe(document.body);
    expect(focusedRow()).toBe(view.api.getSnapshot().focusedCell?.rowId);
    expect(domProblems(view)).toEqual([]);
  });

  it("T-KB-19 the focused row is deleted while it is scrolled away", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    await scrollTo(view, 60);
    view.server.rows = view.server.rows.filter((r) => r.id !== "r5");
    act(() => void view.api.refresh({ mode: "reset" }));
    await view.rest();
    expect(document.activeElement).not.toBe(document.body);
    expect(view.api.getSnapshot().focusedCell?.rowId).not.toBe("r5");
    expect(focusedRow()).toBe(view.api.getSnapshot().focusedCell?.rowId);
    expect(domProblems(view)).toEqual([]);
  });

  it("T-KB-19 a move that waits for a row does not wait for a column that was hidden", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    const scroller = view.container.querySelector<HTMLElement>(".bmesh-viewport")!;
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "End", ctrlKey: true });
      fireEvent.scroll(scroller);
    });
    act(() => void view.api.setColumnVisibility("n", false));
    await view.rest();
    act(
      () =>
        void view.api.setFilter({
          kind: "predicate",
          predicate: { field: "n", op: "lt", value: 40 },
        }),
    );
    await view.rest();
    expect(document.activeElement).not.toBe(document.body);
    expect(focusedRow()).toBe(view.api.getSnapshot().focusedCell?.rowId);
    expect(domProblems(view)).toEqual([]);
  });

  // T-KB-28: every key goes on from where the last key went, also when that cell is not drawn yet.
  const press = (...keys: string[]): void =>
    act(() => {
      for (const name of keys) {
        const key = name.replace(/^[+^]/, "");
        const mods = { shiftKey: name.startsWith("+"), ctrlKey: name.startsWith("^") };
        fireEvent.keyDown(document.activeElement!, { key, ...mods });
      }
    });
  /** happy-dom does not fire `scroll` when a script sets `scrollTop`. */
  const draw = async (view: View): Promise<void> => {
    act(() => void fireEvent.scroll(view.container.querySelector(".bmesh-viewport")!));
    await view.rest();
  };
  const focusedColumn = (): string | null | undefined =>
    document.activeElement?.getAttribute("data-bmesh-column-id");
  const selected = (view: View): string[] => [...view.api.getSnapshot().selection.include.keys()];

  it("T-KB-28 rows and columns add up while the row is not drawn", async () => {
    const view = await open(200);
    const columns = getVisibleColumnIds(view.api.getSnapshot());
    focusOn(view, "r5");
    press("PageDown", "PageDown", "PageDown", "ArrowLeft", "ArrowUp", "End", "ArrowDown");
    expect(focusedRow()).toBe("r15"); // drawn already; the DOM focus waits there
    await draw(view);
    expect(focusedRow()).toBe("r35");
    expect(focusedColumn()).toBe(columns.at(-1));
    expect(view.api.getSnapshot().focusedCell).toEqual({ rowId: "r35", columnId: columns.at(-1) });
    expect(domProblems(view)).toEqual([]);
  });

  it("T-KB-28 a move back to a drawn row ends the wait: nothing pulls the focus away later", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    press("^End", "^Home", "ArrowDown");
    expect(focusedRow()).toBe("r1");
    await draw(view);
    expect(focusedRow()).toBe("r1");
  });

  it("T-KB-28 at the end of the list a key does nothing, and the next one still counts", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    press("^End", "ArrowDown", "ArrowDown", "PageDown", "ArrowUp");
    await draw(view);
    expect(focusedRow()).toBe("r198");
  });

  it("T-KB-28 Space waits for its row, and the keys after it wait too", async () => {
    const view = await open(200, { select: {} });
    focusOn(view, "r5");
    press("PageDown", "PageDown", " ", "ArrowDown", " ");
    expect(selected(view)).toEqual([]);
    await draw(view);
    expect(selected(view)).toEqual(["r25", "r26"]);
    expect(focusedRow()).toBe("r26");
  });

  it("T-KB-28 Enter opens the row that the keys led to", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    press("^End", "ArrowUp", "Enter");
    expect(interactionOf(view.api).getOpenRow()).toBeUndefined();
    await draw(view);
    expect(interactionOf(view.api).getOpenRow()).toBe("r198");
  });

  it("T-KB-28 Ctrl+A keeps its turn between the keys around it", async () => {
    const view = await open(200, { select: {} });
    focusOn(view, "r5");
    press("^End", "^a", " ");
    await draw(view);
    const { selection } = view.api.getSnapshot();
    expect(Sel.isSelected(selection, "r5", null)).toBe(true);
    expect(Sel.isSelected(selection, "r199", null)).toBe(false);
  });

  it("T-KB-28 Shift grows the range from the cell where it started", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    press("+PageDown", "+PageDown", "+ArrowDown", "ArrowDown");
    await draw(view);
    expect(view.api.getSnapshot().cellRanges).toEqual([
      { anchor: { rowId: "r5", columnId: "n" }, focus: { rowId: "r26", columnId: "n" } },
    ]);
    expect(focusedRow()).toBe("r27");
  });

  it("T-EX-09 Shift+click moves the end of the range, or takes it from the focused cell", async () => {
    const view = await open(200);
    const click = (id: string, columnId: string, shiftKey: boolean) =>
      act(() => {
        const cell = view.container.querySelector<HTMLElement>(
          `[data-bmesh-row-id="${id}"] [data-bmesh-column-id="${columnId}"]`,
        )!;
        const init = { clientX: 5, clientY: 5, pointerType: "mouse", shiftKey };
        fireEvent.pointerDown(cell, init);
        cell.focus(); // as the browser does before the release
        fireEvent.pointerUp(cell, init);
      });
    const ranges = () =>
      view.api
        .getSnapshot()
        .cellRanges?.map(({ anchor, focus }) =>
          [anchor, focus].map(({ rowId, columnId }) => `${rowId}/${columnId}`).join(" "),
        );
    focusOn(view, "r5");
    click("r7", "region", true);
    expect(ranges()).toEqual(["r5/n r7/region"]);
    click("r2", "n", true);
    expect(ranges()).toEqual(["r5/n r2/n"]);
    click("r8", "n", false);
    click("r9", "n", true);
    expect(ranges()).toEqual(["r8/n r9/n"]);
    expect(focusedRow()).toBe("r9");
  });

  it("T-EX-09 Shift+Home, End and Page move the end, and the rows between are drawn", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    press("+PageDown", "+PageDown", "+PageDown");
    await draw(view);
    const drawn = () =>
      view.api
        .getSnapshot()
        .rowIdByIndex.filter((id) =>
          view.container.querySelector(`[data-bmesh-row-id="${id}"] .bmesh-cell-range-selected`),
        );
    const { rowIdByIndex } = view.api.getSnapshot();
    expect(rowIdByIndex).not.toContain("r5");
    const end = view.api.getSnapshot().cellRanges![0]!.focus.rowId;
    expect(drawn()).toEqual(rowIdByIndex.slice(0, rowIdByIndex.indexOf(end) + 1));
    press("+Home");
    await draw(view);
    expect(view.api.getSnapshot().cellRanges![0]!.anchor.rowId).toBe("r5");
  });

  it("T-EX-09 a hidden column of a corner and an opened group clear the range", async () => {
    const view = await open(200);
    const { columnLayout } = view.api.getSnapshot();
    const [first, second] = columnLayout.visibleMain.map(({ id }) => id);
    const corner = (columnId: string) => ({ rowId: "r5", columnId });
    act(() => view.api.setCellRanges([{ anchor: corner(second!), focus: corner(second!) }]));
    act(() => void view.api.setColumnVisibility(first!, false));
    expect(view.api.getSnapshot().cellRanges).toHaveLength(1);
    act(() => void view.api.setColumnVisibility(second!, false));
    expect(view.api.getSnapshot().cellRanges).toEqual([]);
    act(() => void view.api.setGroupBy([{ field: "region" }]));
    await view.rest();
    const groupId = view.api.getSnapshot().rowIdByIndex[0]!;
    act(() => view.api.setCellRanges([{ anchor: corner("n"), focus: corner("n") }]));
    act(() => void view.api.toggleGroup(groupId));
    expect(view.api.getSnapshot().cellRanges).toEqual([]);
    await view.rest();
  });

  it("T-EX-09 a query change during a drag ends it: no range between other rows", async () => {
    const view = await open(200);
    const cell = (id: string) =>
      view.container.querySelector(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="n"]`)!;
    const point = (clientY: number) => ({ clientX: 5, clientY, pointerType: "mouse" });
    const frame = () => act(() => new Promise((r) => setTimeout(r, 30)));
    for (const isMoved of [true, false]) {
      const ids = view.api.getSnapshot().rowIdByIndex;
      act(() => void fireEvent.pointerDown(cell(ids[3]!), point(100)));
      if (isMoved) {
        act(() => void fireEvent.pointerMove(cell(ids[6]!), point(200)));
        await frame();
        expect(view.api.getSnapshot().cellRanges).toHaveLength(1);
      }
      act(() => void view.api.setSort([{ field: "n", direction: isMoved ? "desc" : "asc" }]));
      await view.rest();
      const rowId = view.api.getSnapshot().rowIdByIndex[4]!;
      act(() => void fireEvent.pointerMove(cell(rowId), point(210)));
      await frame();
      act(() => void fireEvent.pointerUp(cell(rowId), point(210)));
      expect(view.api.getSnapshot().cellRanges ?? []).toEqual([]);
    }
  });

  it("T-KB-28 a click ends the wait: the keys that waited act on no other row", async () => {
    const view = await open(200, { select: {} });
    focusOn(view, "r5");
    press("^End", " ", "Enter");
    const cell = view.container.querySelector(
      '[data-bmesh-row-id="r7"] [data-bmesh-column-id="n"]',
    )!;
    act(() => void fireEvent.pointerDown(cell));
    act(() => (cell as HTMLElement).focus());
    await draw(view);
    expect(focusedRow()).toBe("r7");
    expect(selected(view)).toEqual([]);
    expect(interactionOf(view.api).getOpenRow()).toBeUndefined();
  });

  it("T-KB-28 a key that is not the grid's stays the browser's while a move waits", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    press("^End");
    const isLeftAlone = (key: string): boolean =>
      fireEvent.keyDown(document.activeElement!, { key });
    act(() => {
      expect(isLeftAlone("Tab")).toBe(true);
      expect(isLeftAlone("F5")).toBe(true);
      expect(isLeftAlone(" ")).toBe(false);
    });
    await draw(view);
    expect(focusedRow()).toBe("r199");
  });

  it("T-KB-28 focus stays in the grid when the focused row goes while a move waits", async () => {
    const view = await open(200);
    focusOn(view, "r5");
    press("^End");
    view.server.rows = view.server.rows.filter((r) => r.id !== "r5");
    act(() => void view.api.refresh({ mode: "reset" }));
    for (let i = 0; i < 20; i += 1) {
      await view.run(20);
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(view.container.contains(document.activeElement)).toBe(true);
    }
    await draw(view);
    expect(focusedRow()).toBe(view.api.getSnapshot().focusedCell?.rowId);
    expect(domProblems(view)).toEqual([]);
  });
});
