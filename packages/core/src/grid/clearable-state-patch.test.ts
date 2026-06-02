import { describe, expect, expectTypeOf, it } from "vitest";
import type { ClearableGridStatePatch, GridState } from "./grid-state";

interface Row {
  id: string;
  amount: number;
}

describe("ClearableGridStatePatch", () => {
  it("omits version (a patch is not persisted state)", () => {
    expectTypeOf<ClearableGridStatePatch<Row>>().not.toHaveProperty("version");
  });

  it("makes every field optional and explicit-undefined-able", () => {
    const clearFilter: ClearableGridStatePatch<Row> = { filter: undefined };
    const clearSort: ClearableGridStatePatch<Row> = { sort: undefined };
    const empty: ClearableGridStatePatch<Row> = {};
    expect(Object.hasOwn(clearFilter, "filter")).toBe(true);
    expect("sort" in clearSort).toBe(true);
    expect(Object.keys(empty)).toEqual([]);
  });

  it("recurses into columns so each sub-key is optional and undefined-able", () => {
    const clearWidths: ClearableGridStatePatch<Row> = { columns: { widths: undefined } };
    const clearOrder: ClearableGridStatePatch<Row> = { columns: { order: undefined } };
    expect(Object.hasOwn(clearWidths.columns!, "widths")).toBe(true);
    expect(Object.hasOwn(clearOrder.columns!, "order")).toBe(true);
  });

  it("stays assignable from a non-version GridState projection", () => {
    expectTypeOf<Omit<GridState<Row>, "version">>().toMatchTypeOf<ClearableGridStatePatch<Row>>();
  });
});
