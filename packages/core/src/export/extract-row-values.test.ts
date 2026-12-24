import { describe, expect, it } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import { extractExportColumns, extractRowValueRaw } from "./extract-row-values";

interface Row {
  id: string;
  amount: number;
  when: Date;
}

const columns: ColumnDef<Row>[] = [
  { id: "amount", field: "amount", type: "number" },
  { id: "when", field: "when", type: "date" },
  { id: "actions", type: "actions", actions: [] },
];

describe("extract-row-values", () => {
  it("drops actions columns from the export column set", () => {
    expect(extractExportColumns(columns).map((c) => c.id)).toEqual(["amount", "when"]);
  });

  it("returns native typed values (numbers and Dates stay typed)", () => {
    const when = new Date("2026-01-01T00:00:00.000Z");
    const values = extractExportColumns(columns).map((column) =>
      extractRowValueRaw(column, { id: "a", amount: -5, when }),
    );
    expect(values).toEqual([-5, when]);
    expect(values[0]).toBeTypeOf("number");
    expect(values[1]).toBeInstanceOf(Date);
  });
});
