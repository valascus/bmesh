import { describe, expect, it } from "vitest";
import { getColumnValue, type ColumnDef } from "./column-def";

interface Row {
  id: string;
  amount: number;
}

describe("getColumnValue", () => {
  it("uses value getters for non-field columns and returns undefined for display-only columns", () => {
    const row: Row = { id: "a", amount: 12 };
    const computed: ColumnDef<Row> = { id: "computed", type: "custom", valueGetter: () => 24 };
    const blank: ColumnDef<Row> = { id: "blank", type: "custom" };

    expect(getColumnValue(computed, row)).toBe(24);
    expect(getColumnValue(blank, row)).toBeUndefined();
  });
});
