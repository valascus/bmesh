import { describe, expect, it } from "vitest";
import { buildAllMatchingScope } from "./all-matching-scope";
import { Operator } from "../filtering/operators";

interface Row {
  id: string;
  amount: number;
}

describe("buildAllMatchingScope", () => {
  it("builds a filter-only scope from the effective filter", () => {
    const filter = {
      kind: "predicate" as const,
      predicate: { field: "amount" as const, op: Operator.Gt, value: 10 },
    };
    expect(buildAllMatchingScope<Row>({ getEffectiveFilter: () => filter })).toEqual({ filter });
  });

  it("omits filter when there is no effective filter", () => {
    expect(buildAllMatchingScope<Row>({ getEffectiveFilter: () => undefined })).toEqual({});
  });
});
