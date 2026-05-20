import { describe, expect, it } from "vitest";
import type { FilterExpr, GroupClause } from "../adapter/query";
import type { GroupScopePart } from "../grouping/group-rows";
import { buildGroupScopeFilter, remainingGroupClauses } from "./group-scope";

interface Row {
  id: string;
  desk: string;
  currency: string;
  amount: number;
}

describe("buildGroupScopeFilter", () => {
  it("AND-merges the original filter with equality predicates for every group scope path part", () => {
    const original: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "amount", op: "gte", value: 10 },
    };
    const path: GroupScopePart<Row>[] = [
      { field: "desk", key: "A" },
      { field: "currency", key: "USD" },
    ];

    const result = buildGroupScopeFilter(original, path);

    expect(result.ok && result.value).toEqual({
      kind: "and",
      children: [
        original,
        { kind: "predicate", predicate: { field: "desk", op: "eq", value: "A" } },
        { kind: "predicate", predicate: { field: "currency", op: "eq", value: "USD" } },
      ],
    });
  });

  it("returns the original filter when the group scope path is empty", () => {
    const original: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "amount", op: "lte", value: 100 },
    };

    const result = buildGroupScopeFilter(original, []);

    expect(result.ok && result.value).toBe(original);
  });

  it("returns a single equality predicate when there is one path part and no original filter", () => {
    const result = buildGroupScopeFilter<Row>(undefined, [{ field: "desk", key: "A" }]);

    expect(result.ok && result.value).toEqual({
      kind: "predicate",
      predicate: { field: "desk", op: "eq", value: "A" },
    });
  });

  it("rejects undefined group keys because query predicates cannot serialize them", () => {
    const result = buildGroupScopeFilter<Row>(undefined, [{ field: "desk", key: undefined }]);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected validation error");
    expect(result.error).toMatchObject({ kind: "validation" });
  });
});

describe("remainingGroupClauses", () => {
  it("returns group clauses after the expanded level", () => {
    const groupBy: GroupClause<Row>[] = [
      { field: "desk" },
      { field: "currency" },
      { field: "amount" },
    ];

    expect(remainingGroupClauses(groupBy, 0)).toEqual([{ field: "currency" }, { field: "amount" }]);
    expect(remainingGroupClauses(groupBy, 1)).toEqual([{ field: "amount" }]);
    expect(remainingGroupClauses(groupBy, 2)).toEqual([]);
  });

  it("returns an empty list when group clauses are undefined", () => {
    expect(remainingGroupClauses<Row>(undefined, 0)).toEqual([]);
  });
});
