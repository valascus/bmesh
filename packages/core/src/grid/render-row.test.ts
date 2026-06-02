import { describe, expect, it } from "vitest";
import type { GroupRow } from "../grouping/group-rows";
import {
  computeRenderRowMetrics,
  flattenRenderRows,
  insertDetailRows,
  type RenderRow,
} from "./render-row";

interface Row {
  id: string;
  status: string;
}

const group = (overrides?: Partial<GroupRow<Row>>): GroupRow<Row> => ({
  kind: "group",
  id: 'group:status:string:"break"',
  level: 0,
  field: "status",
  key: "break",
  path: [{ field: "status", key: "break" }],
  rowCount: 1,
  aggregations: {},
  children: { kind: "rows", rows: [{ id: "a", status: "break" }] },
  ...overrides,
});

describe("flattenRenderRows", () => {
  it("renders collapsed groups only", () => {
    const groups = [group()];

    expect(flattenRenderRows({ groups, expanded: new Set(), getRowId: (row) => row.id })).toEqual([
      {
        kind: "group",
        rowId: 'group:status:string:"break"',
        group: groups[0],
        expanded: false,
      },
    ]);
  });

  it("renders inline leaf rows when a group is expanded", () => {
    const groups = [group()];

    expect(
      flattenRenderRows({
        groups,
        expanded: new Set(['group:status:string:"break"']),
        getRowId: (row) => row.id,
      }),
    ).toEqual([
      {
        kind: "group",
        rowId: 'group:status:string:"break"',
        group: groups[0],
        expanded: true,
      },
      // Grouped leaf rows carry treegrid hierarchy metadata (depth + position within the group).
      {
        kind: "data",
        rowId: "a",
        row: { id: "a", status: "break" },
        level: 1,
        posInSet: 1,
        setSize: 1,
      },
    ]);
  });

  it("renders nested inline groups when each ancestor is expanded", () => {
    const child = group({
      id: 'group:status:string:"break"|status:string:"paused"',
      level: 1,
      key: "paused",
      path: [
        { field: "status", key: "break" },
        { field: "status", key: "paused" },
      ],
    });
    const groups = [group({ children: { kind: "groups", groups: [child] } })];

    expect(
      flattenRenderRows({
        groups,
        expanded: new Set(['group:status:string:"break"']),
        getRowId: (row) => row.id,
      }).map((row) => row.rowId),
    ).toEqual([
      'group:status:string:"break"',
      'group:status:string:"break"|status:string:"paused"',
    ]);
  });

  it("wraps flat rows as data render rows", () => {
    expect(
      flattenRenderRows({
        rows: [{ id: "a", status: "break" }],
        expanded: new Set(),
        getRowId: (row) => row.id,
      }),
    ).toEqual([{ kind: "data", rowId: "a", row: { id: "a", status: "break" } }]);
  });
});

describe("insertDetailRows", () => {
  it("inserts detail rows immediately after expanded data rows", () => {
    const rowA = { kind: "data" as const, rowId: "a", row: { id: "a", status: "break" } };
    const rowB = { kind: "data" as const, rowId: "b", row: { id: "b", status: "break" } };
    const rows = [rowA, rowB] satisfies RenderRow<Row>[];

    expect(insertDetailRows(rows, new Set(["a"]))).toEqual([
      rowA,
      // A detail under a top-level (flat) data row sits one level deeper.
      { kind: "detail" as const, rowId: "detail:a", parentRowId: "a", row: rowA.row, level: 1 },
      rowB,
    ]);
  });

  it("does not add detail rows after group rows", () => {
    const rows = [
      { kind: "group" as const, rowId: "group:a", group: group(), expanded: true },
    ] satisfies RenderRow<Row>[];

    expect(insertDetailRows(rows, new Set(["group:a"]))).toEqual(rows);
  });

  it("inserts detail rows after grouped inline leaf data rows only", () => {
    const groups = [group()];
    const rows = flattenRenderRows({
      groups,
      expanded: new Set(['group:status:string:"break"']),
      getRowId: (row) => row.id,
    });

    expect(insertDetailRows(rows, new Set(["a", 'group:status:string:"break"']))).toEqual([
      {
        kind: "group",
        rowId: 'group:status:string:"break"',
        group: groups[0],
        expanded: true,
      },
      {
        kind: "data",
        rowId: "a",
        row: { id: "a", status: "break" },
        level: 1,
        posInSet: 1,
        setSize: 1,
      },
      {
        kind: "detail",
        rowId: "detail:a",
        parentRowId: "a",
        row: { id: "a", status: "break" },
        // Detail of a grouped leaf (depth 1) sits at depth 2.
        level: 2,
      },
    ]);
  });
});

describe("computeRenderRowMetrics", () => {
  it("computes fixed-height offsets through row metrics", () => {
    const rows = [
      { kind: "data", rowId: "a", row: { id: "a", status: "break" } },
      { kind: "group", rowId: "group:a", group: group(), expanded: false },
    ] satisfies RenderRow<Row>[];

    const metrics = computeRenderRowMetrics(rows, () => 32);

    expect(metrics.totalHeight).toBe(64);
    expect(metrics.offsets).toEqual([0, 32]);
    expect(metrics.heights).toEqual([32, 32]);
    expect(metrics.indexAtOffset(40)).toBe(1);
  });

  it("uses measured detail height supplied by the row height getter", () => {
    const rows = [
      { kind: "data", rowId: "a", row: { id: "a", status: "break" } },
      { kind: "detail", rowId: "detail:a", parentRowId: "a", row: { id: "a", status: "break" } },
    ] satisfies RenderRow<Row>[];

    const metrics = computeRenderRowMetrics(rows, (row) => (row.kind === "detail" ? 96 : 32));

    expect(metrics.totalHeight).toBe(128);
    expect(metrics.offsets).toEqual([0, 32]);
    expect(metrics.heights).toEqual([32, 96]);
  });
});
