import { Sel } from "@bmesh/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { DefaultBMeshToolbar } from "./grid-toolbar";

interface Row {
  id: string;
}

const column: NormalizedColumn<Row> = {
  kind: "schema",
  id: "id",
  copyable: true,
  column: { id: "id", field: "id", type: "string" },
};

const snapshot: GridSnapshot<Row> = {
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
    widths: {},
    totalWidth: 120,
  },
  highlights: new Map(),
  columnFilters: { id: { op: "contains", value: "1" } },
  selection: Sel.fromIds([]),
};

afterEach(() => cleanup());

describe("DefaultBMeshToolbar", () => {
  it("composes the React toolbar with the default filter chip bar", () => {
    const api = {
      subscribe: vi.fn(() => () => undefined),
      getSnapshot: vi.fn(() => snapshot),
      getCapabilities: () => ({ totalCount: "exact" }),
      getSelectionCount: () => ({ value: 0, precision: "exact" }),
      clearAllColumnFilters: vi.fn(() => ({ ok: true, value: undefined })),
      setColumnFilter: vi.fn(() => ({ ok: true, value: undefined })),
    } as unknown as GridApi<Row>;

    render(<DefaultBMeshToolbar api={api} />);

    expect(screen.getByRole("toolbar", { name: "Grid toolbar" })).toBeTruthy();
    expect(screen.getByText("id Contains 1")).toBeTruthy();
  });
});
