import { encodeOffsetCursor, UnsupportedQueryError } from "@bmesh/adapter-kit";
import { Operator, type Query } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import { translateQuery } from "./translate-query";

interface Row {
  status: string;
  amount: number;
}

describe("translateQuery", () => {
  it("maps an offset range to skip/take", () => {
    const query: Query<Row> = { range: { kind: "offset", offset: 20, limit: 10 } };
    const options = translateQuery(query);
    expect(options.skip).toBe(20);
    expect(options.take).toBe(10);
  });

  it("maps sort clauses to {selector, desc}", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [
        { field: "amount", direction: "desc" },
        { field: "status", direction: "asc" },
      ],
    };
    expect(translateQuery(query).sort).toEqual([
      { selector: "amount", desc: true },
      { selector: "status", desc: false },
    ]);
  });

  it("maps a filter through the array DSL", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
    };
    expect(translateQuery(query).filter).toEqual(["status", "=", "break"]);
  });

  it("requires totalCount always and groupCount only when grouped", () => {
    const flat: Query<Row> = { range: { kind: "offset", offset: 0, limit: 10 } };
    expect(translateQuery(flat).requireTotalCount).toBe(true);
    expect(translateQuery(flat).requireGroupCount).toBeUndefined();
    expect(translateQuery(flat).group).toBeUndefined();

    const grouped: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
    };
    const options = translateQuery(grouped);
    expect(options.requireTotalCount).toBe(true);
    expect(options.requireGroupCount).toBe(true);
    expect(options.group).toEqual([{ selector: "status", isExpanded: false }]);
  });

  it("maps aggregations to totalSummary, and to groupSummary too when grouped", () => {
    const grouped: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    };
    expect(translateQuery(grouped).groupSummary).toEqual([
      { selector: "amount", summaryType: "sum" },
    ]);
    expect(translateQuery(grouped).totalSummary).toEqual([
      { selector: "amount", summaryType: "sum" },
    ]);

    const flat: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      aggregations: [{ function: "count", as: "n" }],
    };
    expect(translateQuery(flat).totalSummary).toEqual([{ summaryType: "count" }]);
    expect(translateQuery(flat).groupSummary).toBeUndefined();
  });

  it("starts a cursorless next page at skip 0", () => {
    const query: Query<Row> = { range: { kind: "cursor", direction: "next", limit: 7 } };
    const options = translateQuery(query);
    expect(options.take).toBe(7);
    expect(options.skip).toBe(0);
  });

  it("derives skip from the cursor offset for a next page", () => {
    const query: Query<Row> = {
      range: { kind: "cursor", direction: "next", limit: 7, cursor: encodeOffsetCursor(14) },
    };
    const options = translateQuery(query);
    expect(options.skip).toBe(14);
    expect(options.take).toBe(7);
  });

  it("walks back by the limit (clamped to zero) for a prev page", () => {
    const query: Query<Row> = {
      range: { kind: "cursor", direction: "prev", limit: 7, cursor: encodeOffsetCursor(10) },
    };
    const options = translateQuery(query);
    // 10 - 7 = 3
    expect(options.skip).toBe(3);
    expect(options.take).toBe(7);
  });

  it("throws on a malformed cursor", () => {
    const query: Query<Row> = {
      range: { kind: "cursor", direction: "next", limit: 7, cursor: "not-a-cursor" },
    };
    expect(() => translateQuery(query)).toThrow();
  });

  describe("INV-5 nothing of a query gets lost", () => {
    const range = { kind: "offset", offset: 0, limit: 10 } as const;

    it("sends the direction of the groups", () => {
      const groupBy = [{ field: "status", direction: "desc" }, { field: "amount" }] as const;
      expect(translateQuery<Row>({ range, groupBy }).group).toEqual([
        { selector: "status", desc: true, isExpanded: false },
        { selector: "amount", isExpanded: false },
      ]);
    });

    it.each<[string, Partial<Query<Row>>]>([
      ["nulls first", { sort: [{ field: "amount", direction: "asc", nulls: "first" }] }],
      [
        "sums by a dimension",
        { aggregations: [{ function: "sum", field: "amount", as: "s", by: "status" }] },
      ],
      ["a sum of nothing", { aggregations: [{ function: "sum", as: "s" }] }],
      ["computed columns", { computedColumns: [{ id: "x", expression: "1", dataType: "number" }] }],
      ["id-in", { filter: { kind: "id-in", ids: ["1"] } }],
      ["false", { filter: { kind: "false" } }],
      [
        "a list",
        {
          filter: {
            kind: "predicate",
            predicate: { field: "status", op: Operator.In, value: ["a"] },
          },
        },
      ],
      [
        "no value",
        { filter: { kind: "predicate", predicate: { field: "status", op: Operator.Eq } } },
      ],
      [
        "NaN",
        {
          filter: {
            kind: "predicate",
            predicate: { field: "amount", op: Operator.Gt, value: Number.NaN },
          },
        },
      ],
    ])("refuses %s", (_name, part) => {
      expect(() => translateQuery<Row>({ range, ...part })).toThrow(UnsupportedQueryError);
    });

    it("nulls last is what a missing `nulls` means, and is sent as such", () => {
      const sort = [{ field: "amount", direction: "asc", nulls: "last" }] as const;
      expect(translateQuery<Row>({ range, sort }).sort).toEqual([
        { selector: "amount", desc: false },
      ]);
    });
  });
});
