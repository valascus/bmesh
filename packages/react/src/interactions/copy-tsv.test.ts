import { Sel } from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";
import type {
  GridApi,
  GridSnapshot,
  GroupRow,
  NormalizedColumn,
  RangeSelection,
} from "@bmesh/core";
import { buildTsvForRange } from "./copy-tsv";

interface Row {
  id: string;
}

const column = (id: string, copyable = true): NormalizedColumn<Row> => ({
  kind: "schema",
  id,
  column: { id, type: "string", field: "id" },
  copyable,
});

const snapshot = (overrides: Partial<GridSnapshot<Row>> = {}): GridSnapshot<Row> => ({
  queryState: { kind: "success", viewQueryKey: "q", fetchedAt: 0 },
  rows: [
    { kind: "data", rowId: "r2", row: { id: "r2" } },
    { kind: "data", rowId: "r3", row: { id: "r3" } },
  ],
  rowsStartIndex: 10,
  rowIdByIndex: ["r2", "r3"],
  pinnedTop: [],
  pinnedBottom: [],
  totalCount: 20,
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 64,
    containerWidth: 600,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [column("account")],
    visibleMain: [column("amount"), column("actions", false), column("status")],
    visibleEnd: [column("computed")],
    hidden: [column("internal")],
    widths: {},
    totalWidth: 500,
  },
  highlights: new Map(),
  selection: Sel.fromIds([]),
  ...overrides,
});

const range = (anchor: [string, string], focus: [string, string]): RangeSelection => ({
  anchor: { rowId: anchor[0], columnId: anchor[1] },
  focus: { rowId: focus[0], columnId: focus[1] },
});

describe("buildTsvForRange", () => {
  it("builds a visible rectangular TSV using formatted copyable cells and CRLF row joins", () => {
    const getFormattedCellValue = vi.fn((rowId: string, columnId: string) => {
      const values: Record<string, string> = {
        "r2:account": "Cash\tMain",
        "r2:amount": "$1\n200",
        "r2:status": "matched\r\nready",
        "r2:computed": "view-only",
        "r3:account": "Brokerage",
        "r3:amount": "$2\r300",
        "r3:status": "pending\nreview",
        "r3:computed": "custom",
      };
      return values[`${rowId}:${columnId}`] ?? "";
    });
    const api = { getFormattedCellValue } as unknown as GridApi<Row>;

    const result = buildTsvForRange({
      api,
      snapshot: snapshot(),
      range: range(["r2", "account"], ["r3", "computed"]),
    });

    expect(result).toEqual({
      ok: true,
      tsv:
        "Cash Main\t$1 200\t\tmatched ready\tview-only\r\n" +
        "Brokerage\t$2 300\t\tpending review\tcustom",
      rowCount: 2,
      columnCount: 5,
      cellCount: 10,
    });
    expect(getFormattedCellValue).not.toHaveBeenCalledWith("r2", "actions");
    expect(getFormattedCellValue).not.toHaveBeenCalledWith("r3", "actions");
    expect(getFormattedCellValue).not.toHaveBeenCalledWith("r2", "internal");
  });

  it("normalizes reversed row and column ranges", () => {
    const api = {
      getFormattedCellValue: vi.fn((rowId: string, columnId: string) => `${rowId}:${columnId}`),
    } as unknown as GridApi<Row>;

    const result = buildTsvForRange({
      api,
      snapshot: snapshot(),
      range: range(["r3", "status"], ["r2", "amount"]),
    });

    expect(result).toEqual({
      ok: true,
      tsv: "r2:amount\t\tr2:status\r\nr3:amount\t\tr3:status",
      rowCount: 2,
      columnCount: 3,
      cellCount: 6,
    });
  });

  it("blocks copy when the range extends outside the loaded window", () => {
    const getFormattedCellValue = vi.fn();

    const result = buildTsvForRange({
      api: { getFormattedCellValue } as unknown as GridApi<Row>,
      snapshot: snapshot({
        rowsStartIndex: 10,
        rowIdByIndex: ["r10", "r11"],
        rows: [
          { kind: "data", rowId: "r10", row: { id: "r10" } },
          { kind: "data", rowId: "r11", row: { id: "r11" } },
        ],
      }),
      range: range(["r10", "amount"], ["r12", "status"]),
    });

    expect(result).toEqual({ ok: false, reason: "unloaded-row" });
    expect(getFormattedCellValue).not.toHaveBeenCalled();
  });

  it("skips group rows inside a mixed copied range", () => {
    const group: GroupRow<Row> = {
      kind: "group",
      id: 'group:id:string:"open"',
      level: 0,
      field: "id",
      key: "open",
      path: [{ field: "id", key: "open" }],
      rowCount: 2,
      aggregations: {},
    };
    const getFormattedCellValue = vi.fn(
      (rowId: string, columnId: string) => `${rowId}:${columnId}`,
    );

    const result = buildTsvForRange({
      api: { getFormattedCellValue } as unknown as GridApi<Row>,
      snapshot: snapshot({
        rows: [
          { kind: "group", rowId: group.id, group, expanded: true },
          { kind: "data", rowId: "r2", row: { id: "r2" } },
        ],
        rowIdByIndex: [group.id, "r2"],
      }),
      range: range([group.id, "account"], ["r2", "amount"]),
    });

    expect(result).toEqual({
      ok: true,
      tsv: "r2:account\tr2:amount",
      rowCount: 1,
      columnCount: 2,
      cellCount: 2,
      skippedRowCount: 1,
    });
    expect(getFormattedCellValue).not.toHaveBeenCalledWith(group.id, "account");
  });

  it("formula-quotes formatted cells that begin with = + - or @", () => {
    const getFormattedCellValue = vi.fn((rowId: string, columnId: string) => {
      const values: Record<string, string> = {
        "r2:account": "=2+2",
        "r2:amount": "+1",
        "r2:status": "-cmd",
        "r2:computed": "@user",
      };
      return values[`${rowId}:${columnId}`] ?? "";
    });
    const api = { getFormattedCellValue } as unknown as GridApi<Row>;

    const result = buildTsvForRange({
      api,
      snapshot: snapshot(),
      range: range(["r2", "account"], ["r2", "computed"]),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      // actions column is non-copyable -> empty; numbers stay native elsewhere but these are
      // formatted strings, so each formula-like leading char is prefix-quoted.
      expect(result.tsv).toBe("'=2+2\t'+1\t\t'-cmd\t'@user");
    }
  });

  it("skips detail rows inside a mixed copied range", () => {
    const getFormattedCellValue = vi.fn(
      (rowId: string, columnId: string) => `${rowId}:${columnId}`,
    );

    const result = buildTsvForRange({
      api: { getFormattedCellValue } as unknown as GridApi<Row>,
      snapshot: snapshot({
        rows: [
          { kind: "data", rowId: "r2", row: { id: "r2" } },
          { kind: "detail", rowId: "detail:r2", parentRowId: "r2", row: { id: "r2" } },
          { kind: "data", rowId: "r3", row: { id: "r3" } },
        ],
        rowIdByIndex: ["r2", "detail:r2", "r3"],
      }),
      range: range(["r2", "account"], ["r3", "amount"]),
    });

    expect(result).toEqual({
      ok: true,
      tsv: "r2:account\tr2:amount\r\nr3:account\tr3:amount",
      rowCount: 2,
      columnCount: 2,
      cellCount: 4,
      skippedRowCount: 1,
    });
    expect(getFormattedCellValue).not.toHaveBeenCalledWith("detail:r2", "account");
  });
});
