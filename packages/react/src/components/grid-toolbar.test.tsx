// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@bgrid/core";
import { BGridToolbar } from "./grid-toolbar";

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
  selection: { kind: "explicit", rowIds: new Set() },
});

afterEach(() => cleanup());

describe("BGridToolbar", () => {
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
      clearAllColumnFilters,
    } as unknown as GridApi<Row>;

    render(
      <BGridToolbar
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
});
