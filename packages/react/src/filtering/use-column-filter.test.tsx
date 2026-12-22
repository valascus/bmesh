// @vitest-environment happy-dom
import { Sel } from "@bmesh/core";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { useColumnFilter } from "./use-column-filter";

interface Row {
  id: string;
  amount: number;
}

const column: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "number", header: "Amount" },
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
    widths: { amount: 120 },
    totalWidth: 120,
  },
  highlights: new Map(),
  messages: { "filter.op.eq": "Equals" },
  columnFilters: { amount: { op: "eq", value: 10 } },
  selection: Sel.fromIds([]),
};

describe("useColumnFilter", () => {
  it("returns filter context and routes setModel through the grid api", () => {
    const setColumnFilter = vi.fn(() => ({ ok: true, value: undefined }));
    const api = {
      subscribe: vi.fn(() => () => undefined),
      getSnapshot: vi.fn(() => snapshot),
      setColumnFilter,
      getEffectiveFilterOperators: vi.fn(() => ["eq", "gt"]),
    } as unknown as GridApi<Row>;

    const { result } = renderHook(() => useColumnFilter(api, column));
    result.current.setModel({ op: "gt", value: 5 });

    expect(result.current.label).toBe("Amount");
    expect(result.current.model).toEqual({ op: "eq", value: 10 });
    expect(result.current.operators).toEqual(["eq", "gt"]);
    expect(result.current.messages("filter.op.eq", "Eq")).toBe("Equals");
    // The editor is the input path: debounced (§6.4(b)).
    expect(setColumnFilter).toHaveBeenCalledWith(
      "amount",
      { op: "gt", value: 5 },
      { debounce: true },
    );
  });
});
