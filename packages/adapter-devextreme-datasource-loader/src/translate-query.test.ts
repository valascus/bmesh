import { encodeOffsetCursor } from "@hbfs-grid/adapter-kit";
import { Operator, type Query } from "@hbfs-grid/core";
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

  it("maps aggregations to groupSummary when grouped and totalSummary when flat", () => {
    const grouped: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    };
    expect(translateQuery(grouped).groupSummary).toEqual([
      { selector: "amount", summaryType: "sum" },
    ]);
    expect(translateQuery(grouped).totalSummary).toBeUndefined();

    const flat: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      aggregations: [{ function: "count", as: "n" }],
    };
    expect(translateQuery(flat).totalSummary).toEqual([{ summaryType: "count" }]);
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
});
