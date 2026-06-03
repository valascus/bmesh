import type { AggregationClause } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import { rekeyAggregations } from "./aggregations";

interface Row {
  amount: number;
  when: Date;
}

describe("rekeyAggregations", () => {
  it("maps raw server keys onto the clause `as` names", () => {
    const clauses: AggregationClause<Row>[] = [
      { function: "sum", field: "amount", as: "sum_amount" },
      { function: "count", as: "cnt" },
    ];
    const result = rekeyAggregations({ sum_amount: 50, cnt: 3 }, clauses);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ sum_amount: 50, cnt: 3 });
  });

  it("passes Date values through and keeps null for missing keys", () => {
    const when = new Date("2020-01-01T00:00:00.000Z");
    const clauses: AggregationClause<Row>[] = [
      { function: "max", field: "when", as: "latest" },
      { function: "min", field: "when", as: "earliest" },
    ];
    const result = rekeyAggregations({ latest: when }, clauses);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ latest: when, earliest: null });
  });

  it("returns an adapter error when a value is not an AggregationValue", () => {
    const clauses: AggregationClause<Row>[] = [{ function: "sum", field: "amount", as: "bad" }];
    const result = rekeyAggregations({ bad: { nested: true } }, clauses);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("adapter");
  });

  it("returns an empty record for no clauses", () => {
    const result = rekeyAggregations({ unrelated: 1 }, []);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({});
  });
});
