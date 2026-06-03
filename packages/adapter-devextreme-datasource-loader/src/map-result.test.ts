import type { Query } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import type { LoadResultObject } from "./load-options";
import { mapResult } from "./map-result";

interface Row {
  id: string;
  status: string;
  amount: number;
}

describe("mapResult", () => {
  it("maps a flat result to a flat response with leaf totalCount", () => {
    const query: Query<Row> = { range: { kind: "offset", offset: 0, limit: 10 } };
    const result: LoadResultObject = {
      data: [{ id: "1", status: "break", amount: 30 }],
      totalCount: 3,
    };
    const mapped = mapResult<Row>(result, query);
    expect(mapped.ok).toBe(true);
    if (mapped.ok && mapped.value.kind === "flat") {
      expect(mapped.value.rows).toHaveLength(1);
      expect(mapped.value.totalCount).toBe(3);
      expect(mapped.value.groupCount).toBeUndefined();
    } else {
      throw new Error("expected flat response");
    }
  });

  it("maps grouped result with groupCount and re-keys GroupItem.summary to aggregations", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    };
    const result: LoadResultObject = {
      data: [
        { key: "break", count: 2, summary: [50], items: null },
        { key: "matched", count: 1, summary: [10], items: null },
      ],
      totalCount: 3,
      groupCount: 2,
    };
    const mapped = mapResult<Row>(result, query);
    expect(mapped.ok).toBe(true);
    if (mapped.ok && mapped.value.kind === "grouped") {
      expect(mapped.value.totalCount).toBe(3);
      expect(mapped.value.groupCount).toBe(2);
      expect(mapped.value.groups[0]).toMatchObject({
        kind: "group",
        key: "break",
        rowCount: 2,
        level: 0,
        aggregations: { amountSum: 50 },
      });
    } else {
      throw new Error("expected grouped response");
    }
  });

  it("returns an adapter error when summary length mismatches the requested aggregations", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    };
    const result: LoadResultObject = {
      data: [{ key: "break", count: 2, summary: [], items: null }],
      totalCount: 2,
      groupCount: 1,
    };
    const mapped = mapResult<Row>(result, query);
    expect(mapped.ok).toBe(false);
    if (!mapped.ok) {
      expect(mapped.error.kind).toBe("adapter");
    }
  });

  it("coerces a non-scalar summary value to null", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    };
    const result: LoadResultObject = {
      data: [
        // A misbehaving backend echoes an object where a scalar is expected.
        { key: "break", count: 2, summary: [{ unexpected: true } as never], items: null },
      ],
      totalCount: 2,
      groupCount: 1,
    };
    const mapped = mapResult<Row>(result, query);
    expect(mapped.ok).toBe(true);
    if (mapped.ok && mapped.value.kind === "grouped") {
      expect(mapped.value.groups[0]).toMatchObject({ aggregations: { amountSum: null } });
    } else {
      throw new Error("expected grouped response");
    }
  });

  it("derives rowCount from nested leaf counts when count is absent on a multi-level group", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }, { field: "amount" }],
    };
    const result: LoadResultObject = {
      data: [
        {
          // No `count` on the outer group; its `items` are two nested groups.
          // `items.length` would wrongly yield 2 (number of child groups); the
          // true leaf count is 5 (3 + 2).
          key: "break",
          items: [
            { key: 30, count: 3, items: null },
            { key: 20, count: 2, items: null },
          ],
        },
      ],
      totalCount: 5,
      groupCount: 1,
    };
    const mapped = mapResult<Row>(result, query);
    expect(mapped.ok).toBe(true);
    if (mapped.ok && mapped.value.kind === "grouped") {
      expect(mapped.value.groups[0]?.rowCount).toBe(5);
    } else {
      throw new Error("expected grouped response");
    }
  });

  it("recurses nested groups and attaches leaf rows when expanded", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }, { field: "amount" }],
    };
    const result: LoadResultObject = {
      data: [
        {
          key: "break",
          count: 1,
          items: [{ key: 30, count: 1, items: [{ id: "1", status: "break", amount: 30 }] }],
        },
      ],
      totalCount: 1,
      groupCount: 1,
    };
    const mapped = mapResult<Row>(result, query);
    expect(mapped.ok).toBe(true);
    if (mapped.ok && mapped.value.kind === "grouped") {
      const child = mapped.value.groups[0]?.children;
      expect(child?.kind).toBe("groups");
      if (child?.kind === "groups") {
        expect(child.groups[0]?.level).toBe(1);
        expect(child.groups[0]?.children).toEqual({
          kind: "rows",
          rows: [{ id: "1", status: "break", amount: 30 }],
        });
      }
    } else {
      throw new Error("expected grouped response");
    }
  });
});
