import { describe, expect, it } from "vitest";
import { deriveCellClasses, deriveRowClasses, type FormatContext } from "@bgrid/core";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

describe("conditional-format derivation reuse from @bgrid/react", () => {
  it("derives the same tone classes that the composer applies (stable for export reuse)", () => {
    const cell = deriveCellClasses<{ amount: number }>(
      { cellClassRules: { "bgrid-cell-tone-danger": (v) => (v as number) < 0 } },
      -1,
      { amount: -1 },
      ctx,
    );
    expect(cell).toEqual(["bgrid-cell-tone-danger"]);
    const rowClasses = deriveRowClasses<{ amount: number }>(
      { rowClassRules: { "bgrid-row-tone-danger": (r) => r.amount < 0 } },
      { amount: -1 },
      ctx,
    );
    expect(rowClasses).toEqual(["bgrid-row-tone-danger"]);
  });
});
