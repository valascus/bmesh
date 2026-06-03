import { Operator, type FilterExpr } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import { translateFilter } from "./translate-filter";

interface Row {
  status: string;
  amount: number;
}

describe("translateFilter", () => {
  it("translates a single predicate to [selector, op, value]", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    };
    expect(translateFilter(filter)).toEqual(["status", "=", "break"]);
  });

  it("joins an AND group with string separators", () => {
    const filter: FilterExpr<Row> = {
      kind: "and",
      children: [
        { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
        { kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 10 } },
      ],
    };
    expect(translateFilter(filter)).toEqual([["status", "=", "break"], "and", ["amount", ">", 10]]);
  });

  it("joins an OR group with string separators", () => {
    const filter: FilterExpr<Row> = {
      kind: "or",
      children: [
        { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
        { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "matched" } },
      ],
    };
    expect(translateFilter(filter)).toEqual([
      ["status", "=", "break"],
      "or",
      ["status", "=", "matched"],
    ]);
  });

  it("wraps a NOT group with the unary '!' prefix", () => {
    const filter: FilterExpr<Row> = {
      kind: "not",
      child: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
    };
    expect(translateFilter(filter)).toEqual(["!", ["status", "=", "break"]]);
  });

  it("maps contains to the DevExtreme 'contains' operator", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Contains, value: "rea" },
    };
    expect(translateFilter(filter)).toEqual(["status", "contains", "rea"]);
  });

  it("translates isNull to a null equality predicate", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "amount", op: Operator.IsNull },
    };
    expect(translateFilter(filter)).toEqual(["amount", "=", null]);
  });

  it("translates isNotNull to a null inequality predicate", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "amount", op: Operator.IsNotNull },
    };
    expect(translateFilter(filter)).toEqual(["amount", "<>", null]);
  });

  it("returns a no-op (undefined) filter for an empty AND group", () => {
    const filter: FilterExpr<Row> = { kind: "and", children: [] };
    expect(translateFilter(filter)).toBeUndefined();
  });

  it("returns a no-op (undefined) filter for an empty OR group", () => {
    const filter: FilterExpr<Row> = { kind: "or", children: [] };
    expect(translateFilter(filter)).toBeUndefined();
  });

  it("unwraps a single-child AND group to the child filter", () => {
    const filter: FilterExpr<Row> = {
      kind: "and",
      children: [
        { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
      ],
    };
    expect(translateFilter(filter)).toEqual(["status", "=", "break"]);
  });

  it("throws on an unsupported operator", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Between, value: [1, 5] },
    };
    expect(() => translateFilter(filter)).toThrow();
  });
});
