/** Independent review of P7-c/d: the clock of the grid is that of a value being edited too. */
import { expect, it } from "vitest";
import type { NormalizedColumn } from "@bmesh/core";
import { cellEditorOf } from "./cell-values";

it("T-ST-09 a value that is not saved yet is formatted with the clock it is given", () => {
  const own = {
    id: "due",
    field: "due",
    type: "string",
    formatValue: (_value: unknown, _row: unknown, _column: unknown, ctx: { now(): number }) =>
      String(ctx.now()),
  };
  const column = {
    id: "due",
    kind: "schema",
    column: own,
    overlay: own,
  } as unknown as NormalizedColumn<{
    due: string;
  }>;
  const rules = cellEditorOf(column, {} as never) as unknown as {
    format(value: unknown, row: unknown, ctx: unknown): string;
  };
  expect(rules.format("x", { due: "x" }, { locale: "en-US", messages: {}, now: () => 42 })).toBe(
    "42",
  );
});
