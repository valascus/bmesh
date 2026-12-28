import { expect, it } from "vitest";
import type { FilterExpr } from "../adapter/query";
import { canonicalFilterKey } from "./canonical-key";

/** What the hunt for size of 2026-12-28 may not change in a key: what is equal, and what is not. */
const keyOf = (filter: FilterExpr<Record<string, unknown>>): string => {
  const key = canonicalFilterKey(filter);
  if (!key.ok) throw new Error(key.error.message);
  return key.value;
};
const where = (
  op: "eq" | "in" | "between",
  value: unknown,
): FilterExpr<Record<string, unknown>> => ({
  kind: "predicate",
  predicate: { field: "a", op, value },
});

it("values of another type or order have another key, and a set has one in any order", () => {
  const all = [
    where("eq", 1),
    where("eq", "1"),
    where("eq", true),
    where("eq", "true"),
    where("eq", null),
    where("eq", Number.NaN),
    where("eq", "N"),
    where("eq", new Date(0)),
    where("eq", new Date(0).toISOString()),
    where("eq", [1, 2]),
    where("eq", { x: [1, { y: 2 }] }),
    where("eq", { x: [1, { y: "2" }] }),
    where("in", [1, 2]),
    where("in", ["1,2"]),
    where("between", [1, 2]),
    where("between", [2, 1]),
  ].map(keyOf);
  expect(new Set(all).size).toBe(all.length);
  expect(keyOf(where("in", [2, 1, 2]))).toBe(keyOf(where("in", [1, 2])));
  expect(keyOf(where("eq", -0))).toBe(keyOf(where("eq", 0)));
  expect(keyOf(where("eq", { a: 1, b: 2 }))).toBe(keyOf(where("eq", { b: 2, a: 1 })));
});

it("an and in an and is one and, in any order; in an or it is a part of its own", () => {
  const [a, b, c] = [where("eq", 1), where("eq", 2), where("eq", 3)];
  const flat = keyOf({ kind: "and", children: [a, b, c] });
  expect(keyOf({ kind: "and", children: [c, { kind: "and", children: [b, a, b] }] })).toBe(flat);
  expect(keyOf({ kind: "or", children: [c, { kind: "and", children: [b, a] }] })).not.toBe(flat);
  expect(keyOf({ kind: "or", children: [a, a] })).toBe(keyOf(a));
});
