/** A negative amount is written with U+2212 (R-PRO-01). */
import { describe, expect, it } from "vitest";
import type { NormalizedColumn, FormatContext } from "../grid/column-overlay";
import { defaultFormatValue } from "../grid/default-format-value";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

const column = (over: object = {}, numberFormat?: Intl.NumberFormatOptions) =>
  ({
    kind: "schema",
    id: "amount",
    copyable: true,
    column: { id: "amount", field: "amount", type: "currency", currency: "GBP", ...over },
    ...(numberFormat && { overlay: { id: "amount", numberFormat } }),
  }) as unknown as NormalizedColumn<object>;

const show = (value: unknown, of = column(), context = ctx) =>
  defaultFormatValue(value, {}, of, context);

describe("the minus of a currency cell", () => {
  it("is U+2212, as in the money of core", () => {
    expect(show("-5")).toBe("\u2212£5.00");
    expect(show(-5)).toBe("\u2212£5.00");
    expect(show("-5", column({ currency: undefined }))).toBe("\u22125");
    expect(show("-90071992547409931.12")).toBe("\u2212£90,071,992,547,409,931.12");
    expect(show("-5", column(), { ...ctx, locale: "de-DE" })).toBe("\u22125,00\u00a0£");
  });

  it("changes no hyphen that is no minus", () => {
    const named = column({ currency: "GWP" }, { currencyDisplay: "name" });
    expect(show("5", named)).toContain("Guinea-Bissau");
    expect(show("-5", named)).toBe("\u22125.00 Guinea-Bissau pesos");
  });

  it("is left alone in a number column, which is no money", () => {
    const plain = column({ type: "number", currency: undefined });
    expect(show("-5", plain)).toBe("-5");
  });
});
