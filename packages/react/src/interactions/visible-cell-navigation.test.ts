import { Sel } from "@bmesh/core";
import type { GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import {
  getVisibleCellNavigationTarget,
  getVisibleColumnIds,
  getVisibleRowCount,
} from "./visible-cell-navigation";

interface Row {
  id: string;
}

const column = (id: string): NormalizedColumn<Row> => ({
  kind: "schema",
  id,
  column: {
    id,
    field: "id",
    type: "string",
  },
  copyable: true,
});

const snapshot = (overrides: Partial<GridSnapshot<Row>> = {}): GridSnapshot<Row> => ({
  queryState: { kind: "success", viewQueryKey: "q", fetchedAt: 0 },
  rows: [],
  rowsStartIndex: 0,
  rowIdByIndex: ["r1", "r2", "r3", "r4", "r5"],
  pinnedTop: [],
  pinnedBottom: [],
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 90,
    containerWidth: 800,
    rowHeight: 30,
  },
  columnLayout: {
    visibleStart: [column("select")],
    visibleMain: [column("name"), column("amount")],
    visibleEnd: [column("actions")],
    hidden: [column("internal")],
    widths: {},
    totalWidth: 400,
  },
  highlights: new Map(),
  selection: Sel.fromIds([]),
  ...overrides,
});

describe("visible cell navigation", () => {
  it("flattens visible start, main, and end columns while skipping hidden columns", () => {
    expect(getVisibleColumnIds(snapshot())).toEqual(["select", "name", "amount", "actions"]);
  });

  it("never targets a placeholder row", () => {
    const row = (id: string) => ({ kind: "data" as const, rowId: id, row: { id } });
    const withHole = snapshot({
      rows: [
        row("r1"),
        { kind: "placeholder", rowId: "root#1", level: 0, state: "loading" },
        row("r3"),
      ],
      rowIdByIndex: ["r1", "root#1", "r3"],
    });
    expect(
      getVisibleCellNavigationTarget(
        withHole,
        { rowId: "r1", columnId: "name" },
        { key: "ArrowDown" },
      ),
    ).toEqual({ rowId: "r3", columnId: "name" });
  });

  it("computes arrow targets in visible column and row order", () => {
    const current = { rowId: "r2", columnId: "name" };

    expect(getVisibleCellNavigationTarget(snapshot(), current, { key: "ArrowLeft" })).toEqual({
      rowId: "r2",
      columnId: "select",
    });
    expect(getVisibleCellNavigationTarget(snapshot(), current, { key: "ArrowRight" })).toEqual({
      rowId: "r2",
      columnId: "amount",
    });
    expect(getVisibleCellNavigationTarget(snapshot(), current, { key: "ArrowUp" })).toEqual({
      rowId: "r1",
      columnId: "name",
    });
    expect(getVisibleCellNavigationTarget(snapshot(), current, { key: "ArrowDown" })).toEqual({
      rowId: "r3",
      columnId: "name",
    });
  });

  it("skips detail rows when navigating vertically", () => {
    const detailSnapshot = snapshot({
      rows: [
        { kind: "data", rowId: "r1", row: { id: "r1" } },
        { kind: "detail", rowId: "detail:r1", parentRowId: "r1", row: { id: "r1" } },
        { kind: "data", rowId: "r2", row: { id: "r2" } },
      ],
      rowIdByIndex: ["r1", "detail:r1", "r2"],
    });

    expect(
      getVisibleCellNavigationTarget(
        detailSnapshot,
        { rowId: "r1", columnId: "name" },
        { key: "ArrowDown" },
      ),
    ).toEqual({ rowId: "r2", columnId: "name" });
  });

  it("clamps arrow targets at the first and last visible row or column", () => {
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r1", columnId: "select" },
        { key: "ArrowLeft" },
      ),
    ).toEqual({ rowId: "r1", columnId: "select" });
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r1", columnId: "select" },
        { key: "ArrowUp" },
      ),
    ).toEqual({ rowId: "r1", columnId: "select" });
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r5", columnId: "actions" },
        { key: "ArrowRight" },
      ),
    ).toEqual({ rowId: "r5", columnId: "actions" });
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r5", columnId: "actions" },
        { key: "ArrowDown" },
      ),
    ).toEqual({ rowId: "r5", columnId: "actions" });
  });

  it("moves Home and End within the current row", () => {
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r3", columnId: "amount" },
        { key: "Home" },
      ),
    ).toEqual({ rowId: "r3", columnId: "select" });
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r3", columnId: "amount" },
        { key: "End" },
      ),
    ).toEqual({ rowId: "r3", columnId: "actions" });
  });

  it("moves Ctrl or Meta Home and End to the loaded visible grid corners", () => {
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r3", columnId: "amount" },
        { key: "Home", ctrlKey: true },
      ),
    ).toEqual({ rowId: "r1", columnId: "select" });
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r3", columnId: "amount" },
        { key: "End", metaKey: true },
      ),
    ).toEqual({ rowId: "r5", columnId: "actions" });
  });

  it("moves PageUp and PageDown by the viewport row count", () => {
    const pageSnapshot = snapshot({
      rowIdByIndex: ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8"],
      viewport: {
        scrollTop: 0,
        scrollLeft: 0,
        containerHeight: 90,
        containerWidth: 800,
        rowHeight: 30,
      },
    });

    expect(getVisibleRowCount(pageSnapshot)).toBe(3);
    expect(
      getVisibleCellNavigationTarget(
        pageSnapshot,
        { rowId: "r5", columnId: "name" },
        { key: "PageUp" },
      ),
    ).toEqual({ rowId: "r2", columnId: "name" });
    expect(
      getVisibleCellNavigationTarget(
        pageSnapshot,
        { rowId: "r5", columnId: "name" },
        { key: "PageDown" },
      ),
    ).toEqual({ rowId: "r8", columnId: "name" });
  });

  it("returns undefined when rows, columns, or the current cell are not visible", () => {
    expect(
      getVisibleCellNavigationTarget(
        snapshot({ rowIdByIndex: [] }),
        { rowId: "r1", columnId: "name" },
        { key: "ArrowDown" },
      ),
    ).toBeUndefined();
    expect(
      getVisibleCellNavigationTarget(
        snapshot({
          columnLayout: {
            visibleStart: [],
            visibleMain: [],
            visibleEnd: [],
            hidden: [column("name")],
            widths: {},
            totalWidth: 0,
          },
        }),
        { rowId: "r1", columnId: "name" },
        { key: "ArrowDown" },
      ),
    ).toBeUndefined();
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "missing", columnId: "name" },
        { key: "ArrowDown" },
      ),
    ).toBeUndefined();
    expect(
      getVisibleCellNavigationTarget(
        snapshot(),
        { rowId: "r1", columnId: "internal" },
        { key: "ArrowDown" },
      ),
    ).toBeUndefined();
  });
});
