// @vitest-environment happy-dom
import { Sel } from "@bmesh/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { BMeshToolbar } from "./grid-toolbar";

interface Row {
  id: string;
}

const column: NormalizedColumn<Row> = {
  kind: "schema",
  id: "id",
  copyable: true,
  column: { id: "id", field: "id", type: "string" },
};

const makeSnapshot = (active: boolean): GridSnapshot<Row> => ({
  queryState: { kind: "idle" },
  rows: [],
  rowsStartIndex: 0,
  rowIdByIndex: [],
  pinnedTop: [],
  pinnedBottom: [],
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 200,
    containerWidth: 400,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [],
    visibleMain: [column],
    visibleEnd: [],
    hidden: [],
    widths: { id: 120 },
    totalWidth: 120,
  },
  highlights: new Map(),
  messages: { "toolbar.label": "Filters" },
  ...(active ? { columnFilters: { id: { op: "contains", value: "1" } } } : {}),
  selection: Sel.fromIds([]),
});

afterEach(() => cleanup());

describe("BMeshToolbar", () => {
  it("subscribes to snapshots and routes clear-all through the api", () => {
    let snapshot = makeSnapshot(true);
    let listener: (() => void) | undefined;
    const clearAllColumnFilters = vi.fn(() => ({ ok: true, value: undefined }));
    const api = {
      subscribe: vi.fn((nextListener: () => void) => {
        listener = nextListener;
        return () => undefined;
      }),
      getSnapshot: vi.fn(() => snapshot),
      getCapabilities: () => ({ totalCount: "exact" }),
      getSelectionCount: () => ({ value: snapshot.selection.include.size, precision: "exact" }),
      clearAllColumnFilters,
    } as unknown as GridApi<Row>;

    render(
      <BMeshToolbar
        api={api}
        renderStart={(context) => (
          <>
            <span>Active {Object.keys(context.columnFilters ?? {}).length}</span>
            <button type="button" onClick={context.clearAllColumnFilters}>
              Clear
            </button>
          </>
        )}
      />,
    );

    expect(screen.getByRole("toolbar", { name: "Filters" })).toBeTruthy();
    expect(screen.getByText("Active 1")).toBeTruthy();
    screen.getByRole("button", { name: "Clear" }).click();
    expect(clearAllColumnFilters).toHaveBeenCalled();

    snapshot = makeSnapshot(false);
    act(() => listener?.());
    expect(screen.getByText("Active 0")).toBeTruthy();
  });

  it("exposes a precision-aware selection count and a clear handler in the toolbar context", () => {
    const clearSelection = vi.fn();
    const snapshot = makeSnapshot(false);
    snapshot.selection = Sel.fromIds(["a", "b"]);
    snapshot.totalCount = 100;
    const api = {
      subscribe: () => () => undefined,
      getSnapshot: () => snapshot,
      getCapabilities: () => ({ totalCount: "exact" }),
      getSelectionCount: () => ({ value: snapshot.selection.include.size, precision: "exact" }),
      clearSelection,
      refresh: vi.fn(),
      clearAllColumnFilters: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshToolbar
        api={api}
        renderEnd={(context) => (
          <>
            <span>Count {context.selection.count}</span>
            <button type="button" onClick={() => context.selection.clear()}>
              Clear selection
            </button>
          </>
        )}
      />,
    );

    expect(screen.getByText("Count 2")).toBeTruthy();
    screen.getByRole("button", { name: "Clear selection" }).click();
    expect(clearSelection).toHaveBeenCalledTimes(1);
  });

  it("runs a bulk action with the current selection and an ActionContext", () => {
    const onClick = vi.fn();
    const snapshot = makeSnapshot(false);
    snapshot.selection = Sel.fromIds(["a"]);
    const api = {
      subscribe: () => () => undefined,
      getSnapshot: () => snapshot,
      getCapabilities: () => ({ totalCount: "exact" }),
      getSelectionCount: () => ({ value: snapshot.selection.include.size, precision: "exact" }),
      setSelection: vi.fn(),
      refresh: vi.fn(),
      clearAllColumnFilters: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshToolbar
        api={api}
        bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick }]}
        renderEnd={(context) => (
          <button type="button" onClick={() => context.runBulkAction(context.bulkActions[0]!)}>
            {context.bulkActions[0]!.label}
          </button>
        )}
      />,
    );

    screen.getByRole("button", { name: "Write off" }).click();
    expect(onClick).toHaveBeenCalledWith(
      snapshot.selection,
      expect.objectContaining({ gridApi: api, closeMenu: expect.any(Function) }),
    );
  });

  it("announces success only after a bulk action resolves successfully", async () => {
    const onAnnounce = vi.fn();
    const snapshot = makeSnapshot(false);
    snapshot.selection = Sel.fromIds(["a", "b"]);
    const api = {
      subscribe: () => () => undefined,
      getSnapshot: () => snapshot,
      getCapabilities: () => ({ totalCount: "exact" }),
      getSelectionCount: () => ({ value: snapshot.selection.include.size, precision: "exact" }),
      setSelection: vi.fn(),
      refresh: vi.fn(),
      clearAllColumnFilters: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshToolbar
        api={api}
        onAnnounce={onAnnounce}
        bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick: vi.fn() }]}
        renderEnd={(context) => (
          <button type="button" onClick={() => context.runBulkAction(context.bulkActions[0]!)}>
            Run
          </button>
        )}
      />,
    );

    await act(async () => {
      screen.getByRole("button", { name: "Run" }).click();
      await Promise.resolve();
    });
    expect(onAnnounce).toHaveBeenCalledWith("Write off applied to 2 rows");
  });

  it("does not announce success when a bulk action's onClick rejects (warning only)", async () => {
    const onAnnounce = vi.fn();
    const warnings: unknown[] = [];
    const snapshot = makeSnapshot(false);
    snapshot.selection = Sel.fromIds(["a"]);
    const api = {
      subscribe: () => () => undefined,
      getSnapshot: () => snapshot,
      getCapabilities: () => ({ totalCount: "exact" }),
      getSelectionCount: () => ({ value: snapshot.selection.include.size, precision: "exact" }),
      setSelection: vi.fn(),
      refresh: vi.fn(),
      clearAllColumnFilters: () => ({ ok: true, value: undefined }),
      _emitWarning: (event: unknown) => warnings.push(event),
    } as unknown as GridApi<Row>;

    const onClick = vi.fn(() => Promise.reject(new Error("boom")));
    render(
      <BMeshToolbar
        api={api}
        onAnnounce={onAnnounce}
        bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick }]}
        renderEnd={(context) => (
          <button type="button" onClick={() => context.runBulkAction(context.bulkActions[0]!)}>
            Run
          </button>
        )}
      />,
    );

    await act(async () => {
      screen.getByRole("button", { name: "Run" }).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onAnnounce).not.toHaveBeenCalled();
    expect(warnings).toEqual([
      expect.objectContaining({ kind: "action-failed", actionId: "writeOff", scope: "bulk" }),
    ]);
  });

  it("announces a count-less message for none precision (count undefined)", async () => {
    const onAnnounce = vi.fn();
    const snapshot = makeSnapshot(false);
    snapshot.selection = Sel.selectAll(Sel.empty({}, []));
    // totalCount is left unset (undefined) so the count is unknown.
    const api = {
      subscribe: () => () => undefined,
      getSnapshot: () => snapshot,
      getCapabilities: () => ({ totalCount: "none" }),
      getSelectionCount: () => ({ value: 0, precision: "unknown" }),
      setSelection: vi.fn(),
      refresh: vi.fn(),
      clearAllColumnFilters: () => ({ ok: true, value: undefined }),
    } as unknown as GridApi<Row>;

    render(
      <BMeshToolbar
        api={api}
        onAnnounce={onAnnounce}
        bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick: vi.fn() }]}
        renderEnd={(context) => (
          <button type="button" onClick={() => context.runBulkAction(context.bulkActions[0]!)}>
            Run
          </button>
        )}
      />,
    );

    await act(async () => {
      screen.getByRole("button", { name: "Run" }).click();
      await Promise.resolve();
    });
    expect(onAnnounce).toHaveBeenCalledWith("Write off applied to selected rows");
  });

  it("T-SL-70 a custom toolbar cannot run a bulk action on the rows from before a range that is being read", () => {
    const snapshot = { selection: Sel.fromIds(["r3"]), rangeResolving: true, columnFilters: {} };
    const api = {
      subscribe: () => () => undefined,
      getSnapshot: () => snapshot,
      getCapabilities: () => ({ totalCount: "exact" }),
      getSelectionCount: () => ({ value: 1, precision: "exact" }),
    } as unknown as GridApi<Row>;
    const onClick = vi.fn();
    render(
      <BMeshToolbar
        api={api}
        bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick }]}
        renderEnd={(context) => (
          <button type="button" onClick={() => context.runBulkAction(context.bulkActions[0]!)}>
            Go
          </button>
        )}
      />,
    );
    screen.getByRole("button", { name: "Go" }).click();
    expect(onClick).not.toHaveBeenCalled();
  });
});
