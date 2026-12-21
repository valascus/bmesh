import { Operator, type FilterExpr } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import type { LoadFilter } from "./load-options";
import { defaultLoadFilterDialect, translateFilter } from "./translate-filter";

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

  it("treats an empty OR group as FALSE: fails closed without a never-matching predicate (INV-5)", () => {
    const filter: FilterExpr<Row> = { kind: "or", children: [] };
    expect(() => translateFilter(filter)).toThrow(/matches no row/);
  });

  describe("TRUE/FALSE lattice (INV-5)", () => {
    const never: LoadFilter = ["id", "=", null];
    const dialect = { ...defaultLoadFilterDialect, neverMatches: never };
    const eq = (value: string): FilterExpr<Row> => ({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value },
    });
    const TRUE: FilterExpr<Row> = { kind: "and", children: [] };
    const FALSE: FilterExpr<Row> = { kind: "or", children: [] };

    it("or([]) is FALSE and lowers to the dialect's never-matching predicate", () => {
      expect(translateFilter(FALSE, dialect)).toEqual(never);
    });

    it("not(and []) is FALSE; not(or []) is TRUE", () => {
      expect(translateFilter({ kind: "not", child: TRUE }, dialect)).toEqual(never);
      expect(translateFilter({ kind: "not", child: FALSE }, dialect)).toBeUndefined();
    });

    it("or with a TRUE operand is TRUE instead of narrowing to the other operands", () => {
      expect(translateFilter({ kind: "or", children: [TRUE, eq("x")] }, dialect)).toBeUndefined();
    });

    it("and with a FALSE operand is FALSE; not(or(TRUE, x)) is FALSE", () => {
      expect(translateFilter({ kind: "and", children: [FALSE, eq("x")] }, dialect)).toEqual(never);
      expect(
        translateFilter({ kind: "not", child: { kind: "or", children: [TRUE, eq("x")] } }, dialect),
      ).toEqual(never);
    });

    it("drops TRUE from and and FALSE from or", () => {
      expect(translateFilter({ kind: "and", children: [TRUE, eq("x")] }, dialect)).toEqual([
        "status",
        "=",
        "x",
      ]);
      expect(translateFilter({ kind: "or", children: [FALSE, eq("x")] }, dialect)).toEqual([
        "status",
        "=",
        "x",
      ]);
    });

    it("a false node is FALSE; not(false) is TRUE", () => {
      expect(translateFilter({ kind: "false" }, dialect)).toEqual(never);
      expect(translateFilter({ kind: "not", child: { kind: "false" } }, dialect)).toBeUndefined();
    });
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
