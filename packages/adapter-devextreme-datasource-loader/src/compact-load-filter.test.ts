import { Operator, type FilterExpr } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import { compactLoadFilter, loadFilterDepth } from "./compact-load-filter";
import type { LoadFilter } from "./load-options";
import {
  FilterTranslationError,
  translateFilter,
  type LoadFilterDialect,
} from "./translate-filter";

const a = ["a", "=", 1] as const;
const b = ["b", "=", 2] as const;
const c = ["c", "=", 3] as const;

describe("compactLoadFilter", () => {
  it("INV-5 refuses the opposite of an empty filter: no row, which would become every row", () => {
    expect(() => compactLoadFilter(["!", []])).toThrow(FilterTranslationError);
    expect(() => compactLoadFilter([["a", "=", 1], "and", ["!", [[]]]])).toThrow(
      FilterTranslationError,
    );
  });

  it("drops empty filters and never returns [[]]", () => {
    expect(compactLoadFilter(undefined)).toBeUndefined();
    expect(compactLoadFilter(null)).toBeUndefined();
    expect(compactLoadFilter([])).toBeUndefined();
    expect(compactLoadFilter([[]])).toBeUndefined();
    expect(compactLoadFilter([[[]], "and", []])).toBeUndefined();
  });

  it("unwraps single-operand groups at every level", () => {
    expect(compactLoadFilter([[[a]]])).toEqual(a);
    expect(compactLoadFilter([[a], "and", []])).toEqual(a);
  });

  it("flattens nested groups that share the parent combinator", () => {
    expect(compactLoadFilter([[a, "and", b], "and", [c]])).toEqual([a, "and", b, "and", c]);
    expect(compactLoadFilter([[a, "or", b], "or", c])).toEqual([a, "or", b, "or", c]);
  });

  it("keeps groups with a different combinator nested", () => {
    expect(compactLoadFilter([[a, "or", b], "and", c])).toEqual([[a, "or", b], "and", c]);
  });

  it("keeps mixed-combinator groups as they are", () => {
    expect(compactLoadFilter([a, "and", b, "or", c])).toEqual([a, "and", b, "or", c]);
  });

  it("collapses double negation", () => {
    expect(compactLoadFilter(["!", ["!", a]])).toEqual(a);
    expect(compactLoadFilter(["!", [[a]]])).toEqual(["!", a]);
  });

  it("treats a missing combinator as DevExtreme's implicit and", () => {
    expect(compactLoadFilter([a, b])).toEqual([a, "and", b]);
  });

  it("enforces maxDepth after compaction", () => {
    const deep = [[[[a, "or", b], "and", c]]] as unknown as LoadFilter;
    expect(loadFilterDepth(compactLoadFilter(deep))).toBe(3);
    expect(() => compactLoadFilter(deep, { maxDepth: 2 })).toThrow(FilterTranslationError);
    expect(compactLoadFilter(deep, { maxDepth: 3 })).toEqual([[a, "or", b], "and", c]);
  });
});

describe("translateFilter dialect hook", () => {
  interface Row {
    status: string;
  }
  const dialect: LoadFilterDialect = {
    operators: { [Operator.Eq]: "==" },
    unaryNot: false,
    lowerNode: (node, ctx) => (node.kind === "false" ? ["id", "=", "none"] : ctx.fallback()),
  };

  it("uses the dialect operator table", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "x" },
    };
    expect(translateFilter(filter, dialect)).toEqual(["status", "==", "x"]);
  });

  it("rejects operators outside the table", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Contains, value: "x" },
    };
    expect(() => translateFilter(filter, dialect)).toThrow(FilterTranslationError);
  });

  it("rejects unary not when the dialect disallows it", () => {
    const filter: FilterExpr<Row> = {
      kind: "not",
      child: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "x" } },
    };
    expect(() => translateFilter(filter, dialect)).toThrow(/Unary/);
  });

  it("lets lowerNode handle nodes the default translation rejects, also inside groups", () => {
    const filter: FilterExpr<Row> = {
      kind: "and",
      children: [
        { kind: "false" },
        { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "x" } },
      ],
    };
    expect(translateFilter(filter, dialect)).toEqual([
      ["id", "=", "none"],
      "and",
      ["status", "==", "x"],
    ]);
  });
});
