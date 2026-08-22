import { describe, expect, it } from "vitest";
import { deriveCellClasses, deriveRowClasses, type FormatContext } from "@bmesh/core";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

describe("conditional-format derivation reuse from @bmesh/react", () => {
  it("derives the same tone classes that the composer applies (stable for export reuse)", () => {
    const cell = deriveCellClasses<{ amount: number }>(
      { cellClassRules: { "bmesh-cell-tone-danger": (v) => (v as number) < 0 } },
      -1,
      { amount: -1 },
      ctx,
    );
    expect(cell).toEqual(["bmesh-cell-tone-danger"]);
    const rowClasses = deriveRowClasses<{ amount: number }>(
      { rowClassRules: { "bmesh-row-tone-danger": (r) => r.amount < 0 } },
      { amount: -1 },
      ctx,
    );
    expect(rowClasses).toEqual(["bmesh-row-tone-danger"]);
  });
});
