import { Sel, type Selection } from "../../selection/sel";
import { describe, expect, it } from "vitest";
import type { FilterExpr } from "../../adapter/query";
import {
  aggregationClausesEqual,
  columnFiltersEqual,
  filtersCanonicallyEqual,
  groupClausesEqual,
  groupClausesPrefix,
  selectionsEqual,
  sortClausesEqual,
  stringArraysEqual,
  uniqueStrings,
} from "./equality";

interface Row {
  id: string;
  amount: number;
  name: string;
}

const eq = (field: "amount" | "name", value: unknown): FilterExpr<Row> =>
  ({ kind: "predicate", predicate: { field, op: "eq", value } }) as FilterExpr<Row>;

describe("internal/equality", () => {
  it("sortClausesEqual compares field and direction in order", () => {
    expect(sortClausesEqual<Row>(undefined, undefined)).toBe(true);
    expect(sortClausesEqual<Row>([], undefined)).toBe(false);
    expect(
      sortClausesEqual<Row>(
        [{ field: "amount", direction: "asc" }],
        [{ field: "amount", direction: "asc" }],
      ),
    ).toBe(true);
    expect(
      sortClausesEqual<Row>(
        [{ field: "amount", direction: "asc" }],
        [{ field: "amount", direction: "desc" }],
      ),
    ).toBe(false);
  });

  it("groupClausesEqual and groupClausesPrefix compare fields", () => {
    expect(groupClausesEqual<Row>([{ field: "name" }], [{ field: "name" }])).toBe(true);
    expect(groupClausesEqual<Row>([{ field: "name" }], [{ field: "amount" }])).toBe(false);
    expect(
      groupClausesPrefix<Row>([{ field: "name" }], [{ field: "name" }, { field: "amount" }]),
    ).toBe(true);
    expect(groupClausesPrefix<Row>(undefined, [{ field: "name" }])).toBe(false);
    expect(groupClausesPrefix<Row>([{ field: "amount" }], [{ field: "name" }])).toBe(false);
  });

  it("aggregationClausesEqual compares field, function and alias", () => {
    expect(
      aggregationClausesEqual<Row>(
        [{ field: "amount", function: "sum", as: "s" }],
        [{ field: "amount", function: "sum", as: "s" }],
      ),
    ).toBe(true);
    expect(
      aggregationClausesEqual<Row>(
        [{ field: "amount", function: "sum", as: "s" }],
        [{ field: "amount", function: "avg", as: "s" }],
      ),
    ).toBe(false);
  });

  it("string helpers", () => {
    expect(stringArraysEqual(["a", "b"], ["a", "b"])).toBe(true);
    expect(stringArraysEqual(["a", "b"], ["b", "a"])).toBe(false);
    expect(uniqueStrings(["a", "b", "a"])).toEqual(["a", "b"]);
  });

  it("columnFiltersEqual compares models structurally", () => {
    expect(columnFiltersEqual(undefined, {})).toBe(true);
    expect(
      columnFiltersEqual({ amount: { op: "eq", value: 1 } }, { amount: { op: "eq", value: 1 } }),
    ).toBe(true);
    expect(
      columnFiltersEqual({ amount: { op: "eq", value: 1 } }, { amount: { op: "eq", value: 2 } }),
    ).toBe(false);
    expect(
      columnFiltersEqual(
        { name: { op: "in", values: ["a", "b"] } },
        { name: { op: "in", values: ["a", "b"] } },
      ),
    ).toBe(true);
  });

  it("filtersCanonicallyEqual: undefined only equals undefined", () => {
    expect(filtersCanonicallyEqual<Row>(undefined, undefined)).toBe(true);
    expect(filtersCanonicallyEqual<Row>(eq("amount", 1), undefined)).toBe(false);
    expect(filtersCanonicallyEqual<Row>(eq("amount", 1), eq("amount", 1))).toBe(true);
    expect(filtersCanonicallyEqual<Row>(eq("amount", 1), eq("amount", 2))).toBe(false);
  });

  it("filtersCanonicallyEqual: and/or children are order-free, like the canonical query key", () => {
    const a = eq("amount", 1);
    const b = eq("name", "x");
    expect(
      filtersCanonicallyEqual<Row>(
        { kind: "or", children: [a, b] },
        { kind: "or", children: [b, a] },
      ),
    ).toBe(true);
    expect(
      filtersCanonicallyEqual<Row>(
        { kind: "and", children: [a, b] },
        { kind: "and", children: [b, a] },
      ),
    ).toBe(true);
    expect(
      filtersCanonicallyEqual<Row>(
        { kind: "or", children: [a, b] },
        { kind: "and", children: [b, a] },
      ),
    ).toBe(false);
    const all = (filter: FilterExpr<Row>): Selection<Row> =>
      Sel.selectAll(Sel.empty<Row>({ filter }, []));
    expect(
      selectionsEqual(all({ kind: "or", children: [a, b] }), all({ kind: "or", children: [b, a] })),
    ).toBe(true);
  });

  it("selectionsEqual compares ids and select-all selections", () => {
    const a: Selection<Row> = Sel.fromIds(["1", "2"]);
    const b: Selection<Row> = Sel.fromIds(["2", "1"]);
    expect(selectionsEqual(a, b)).toBe(true);
    expect(selectionsEqual(a, Sel.fromIds(["1"]))).toBe(false);
    const all = (filter?: FilterExpr<Row>): Selection<Row> =>
      Sel.selectAll(Sel.empty(filter !== undefined ? { filter } : {}, []));
    expect(selectionsEqual(all(eq("amount", 1)), all(eq("amount", 1)))).toBe(true);
    expect(selectionsEqual(all(eq("amount", 1)), all())).toBe(false);
    expect(selectionsEqual(a, all())).toBe(false);
  });
  it("clause helpers match the canonical key: nulls, group direction, aggregation by", () => {
    expect(
      sortClausesEqual<Row>(
        [{ field: "amount", direction: "asc" }],
        [{ field: "amount", direction: "asc", nulls: "last" }],
      ),
    ).toBe(true);
    expect(
      sortClausesEqual<Row>(
        [{ field: "amount", direction: "asc" }],
        [{ field: "amount", direction: "asc", nulls: "first" }],
      ),
    ).toBe(false);
    expect(groupClausesEqual<Row>([{ field: "name" }], [{ field: "name", direction: "asc" }])).toBe(
      true,
    );
    expect(
      groupClausesEqual<Row>([{ field: "name" }], [{ field: "name", direction: "desc" }]),
    ).toBe(false);
    expect(
      aggregationClausesEqual<Row>(
        [{ function: "sum", field: "amount", as: "t", by: "name" }],
        [{ function: "sum", field: "amount", as: "t", by: ["name"] }],
      ),
    ).toBe(true);
    expect(
      aggregationClausesEqual<Row>(
        [{ function: "sum", field: "amount", as: "t", by: "name" }],
        [{ function: "sum", field: "amount", as: "t" }],
      ),
    ).toBe(false);
  });
});
