import { describe, expect, it } from "vitest";
import { buildGroupRows, type GroupNode } from "./group-tree";

interface Row {
  id: string;
  status: string;
  amount: number;
}

describe("buildGroupRows", () => {
  it("reconstructs a flat group level into GroupRow[]", () => {
    const nodes: GroupNode[] = [
      { field: "status", key: "break", rowCount: 2, aggregations: { sum: 50 } },
      { field: "status", key: "matched", rowCount: 1, aggregations: { sum: 10 } },
    ];
    const rows = buildGroupRows<Row>(nodes, ["sum"]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: "group",
      level: 0,
      field: "status",
      key: "break",
      rowCount: 2,
      aggregations: { sum: 50 },
      id: 'group:status:string:"break"',
    });
    expect(rows[0]?.path).toEqual([{ field: "status", key: "break" }]);
  });

  it("recurses nested groups and assigns levels + composite ids", () => {
    const nodes: GroupNode[] = [
      {
        field: "status",
        key: "break",
        rowCount: 2,
        children: [{ field: "amount", key: 20, rowCount: 1 }],
      },
    ];
    const rows = buildGroupRows<Row>(nodes, []);
    const child = rows[0]?.children;
    expect(child?.kind).toBe("groups");
    if (child?.kind !== "groups") throw new Error("expected nested groups");
    expect(child.groups[0]?.level).toBe(1);
    expect(child.groups[0]?.id).toBe('group:status:string:"break"|amount:number:20');
  });

  it("attaches leaf rows when a node carries rows", () => {
    const nodes: GroupNode[] = [
      {
        field: "status",
        key: "matched",
        rowCount: 1,
        rows: [{ id: "2", status: "matched", amount: 10 }],
      },
    ];
    const rows = buildGroupRows<Row>(nodes, []);
    expect(rows[0]?.children).toEqual({
      kind: "rows",
      rows: [{ id: "2", status: "matched", amount: 10 }],
    });
  });

  it("defaults missing aggregation keys to null", () => {
    const nodes: GroupNode[] = [{ field: "status", key: "break", rowCount: 2 }];
    const rows = buildGroupRows<Row>(nodes, ["sum"]);
    expect(rows[0]?.aggregations).toEqual({ sum: null });
  });

  it("encodes special keys to match @hbfs-grid/core's group-row encoder", () => {
    const date = new Date("2020-01-01T00:00:00.000Z");
    const nodes: GroupNode[] = [
      { field: "amount", key: undefined, rowCount: 1 },
      { field: "amount", key: Number.NaN, rowCount: 1 },
      { field: "when", key: date, rowCount: 1 },
    ];
    const rows = buildGroupRows<Row>(nodes, []);
    expect(rows[0]?.id).toBe("group:amount:undefined");
    expect(rows[1]?.id).toBe("group:amount:number:NaN");
    expect(rows[2]?.id).toBe(`group:when:date:${date.toISOString()}`);
  });
});
