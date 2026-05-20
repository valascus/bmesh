import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot, GroupRow, NormalizedColumn, Selection } from "@bgrid/core";
import { useGridInteractions } from "./use-grid-interactions";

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
  selection: { kind: "explicit", rowIds: new Set() },
  focusedCell: { rowId: "r1", columnId: "id" },
});

const makeApi = (initialSnapshot: GridSnapshot<Row> = baseSnapshot()) => {
  let snapshot = initialSnapshot;
  const api = {
    getSnapshot: () => snapshot,
    setSelection: vi.fn((selection: Selection<Row>) => {
      snapshot = { ...snapshot, selection };
      return { ok: true, value: undefined };
    }),
    focusCell: vi.fn((rowId: string, columnId?: string) => {
      if (columnId !== undefined) snapshot = { ...snapshot, focusedCell: { rowId, columnId } };
      return { ok: true, value: undefined };
    }),
    getRenderRow: vi.fn((rowId: string) => snapshot.rows.find((row) => row.rowId === rowId)),
    toggleGroup: vi.fn((rowId: string) => {
      snapshot = {
        ...snapshot,
        rows: snapshot.rows.map((row) =>
          row.rowId === rowId && row.kind === "group" ? { ...row, expanded: !row.expanded } : row,
        ),
      };
      return { ok: true, value: undefined };
    }),
    getFormattedCellValue: vi.fn((rowId: string, columnId: string) => `${rowId}:${columnId}`),
    _notifyRowClick: vi.fn(),
  } as unknown as GridApi<Row>;
  return { api, getSnapshot: () => snapshot };
};

const Harness = ({
  api,
  onAnnounce,
}: {
  api: GridApi<Row>;
  onAnnounce?: (message: string) => void;
}) => {
  const interactions = useGridInteractions(api, onAnnounce ? { onAnnounce } : {});
  return (
    <div data-testid="viewport" onKeyDown={interactions.onViewportKeyDown}>
      <div data-testid="row-r2" onClick={(event) => interactions.onRowClick("r2", event)} />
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

  it("moves focus with arrow keys and extends ranges with Shift+Arrow", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "ArrowRight" });
    expect(api.focusCell).toHaveBeenLastCalledWith("r1", "amount");

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "ArrowDown", shiftKey: true });
    expect(getSnapshot().selection).toMatchObject({
      kind: "explicit",
      ranges: [
        { anchor: { rowId: "r1", columnId: "amount" }, focus: { rowId: "r2", columnId: "amount" } },
      ],
    });
    expect(api.focusCell).toHaveBeenLastCalledWith("r2", "amount");
  });

  it("selects loaded rows with Ctrl+A and clears ranges before rows with Escape", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} />);
    const viewport = screen.getByTestId("viewport");

    fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
    expect([
      ...(getSnapshot().selection as Extract<Selection<Row>, { kind: "explicit" }>).rowIds,
    ]).toEqual(["r1", "r2", "r3"]);

    fireEvent.keyDown(viewport, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(viewport, { key: "Escape" });
    expect(
      (getSnapshot().selection as Extract<Selection<Row>, { kind: "explicit" }>).ranges,
    ).toBeUndefined();
    expect([
      ...(getSnapshot().selection as Extract<Selection<Row>, { kind: "explicit" }>).rowIds,
    ]).toEqual(["r1", "r2", "r3"]);

    fireEvent.keyDown(viewport, { key: "Escape" });
    expect([
      ...(getSnapshot().selection as Extract<Selection<Row>, { kind: "explicit" }>).rowIds,
    ]).toEqual([]);
  });

  it("updates row selection from click modifiers", () => {
    const { api, getSnapshot } = makeApi();
    render(<Harness api={api} />);
    const row = screen.getByTestId("row-r2");

    fireEvent.click(row);
    expect([
      ...(getSnapshot().selection as Extract<Selection<Row>, { kind: "explicit" }>).rowIds,
    ]).toEqual(["r2"]);

    fireEvent.click(row, { ctrlKey: true });
    expect([
      ...(getSnapshot().selection as Extract<Selection<Row>, { kind: "explicit" }>).rowIds,
    ]).toEqual([]);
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

    expect(
      (getSnapshot().selection as Extract<Selection<Row>, { kind: "explicit" }>).ranges,
    ).toEqual([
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

  it("announces Ctrl+C with no focused cell or range selected", () => {
    const snapshot = baseSnapshot();
    delete snapshot.focusedCell;
    const { api } = makeApi(snapshot);
    const announce = vi.fn();
    render(<Harness api={api} onAnnounce={announce} />);

    fireEvent.keyDown(screen.getByTestId("viewport"), { key: "c", ctrlKey: true });

    expect(announce).toHaveBeenCalledWith("Nothing selected to copy.");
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
