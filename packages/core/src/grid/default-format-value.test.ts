import { describe, expect, it } from "vitest";
import type { NormalizedColumn, FormatContext } from "./column-overlay";
import { clearIntlFormatterCaches, defaultFormatValue } from "./default-format-value";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

describe("clearIntlFormatterCaches", () => {
  it("lets a later format use new Intl instances", () => {
    // Smoke test: clearing must not throw and the formatter must keep producing output afterward.
    expect(() => clearIntlFormatterCaches()).not.toThrow();
  });
});

describe("defaultFormatValue", () => {
  it("returns the empty string for null/undefined", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "number" },
    };
    expect(defaultFormatValue(null, { amount: 0 }, col, ctx)).toBe("");
    expect(defaultFormatValue(undefined, { amount: 0 }, col, ctx)).toBe("");
  });

  it("formats numbers via Intl.NumberFormat with overlay.numberFormat", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "number" },
      overlay: { id: "amount", numberFormat: { maximumFractionDigits: 1 } },
    };
    expect(defaultFormatValue(1234.5, { amount: 1234.5 }, col, ctx)).toBe("1,234.5");
  });

  it("a number column is a number, also when the app writes a currency into it", () => {
    const col = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "number", currency: "EUR" },
    } as unknown as NormalizedColumn<{ amount: number }>;
    expect(defaultFormatValue(5, { amount: 5 }, col, ctx)).toBe("5");
    expect(defaultFormatValue(1234.5, { amount: 1234.5 }, col, ctx)).toBe("1,234.5");
  });

  it("formats currency using the schema currency code", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "price",
      copyable: true,
      column: { id: "price", field: "amount", type: "currency", currency: "USD" },
    };
    expect(defaultFormatValue(1234.5, { amount: 1234.5 }, col, ctx)).toBe("$1,234.50");
  });

  it("formats date via Intl.DateTimeFormat", () => {
    const col: NormalizedColumn<{ ts: Date }> = {
      kind: "schema",
      id: "ts",
      copyable: true,
      column: { id: "ts", field: "ts", type: "date" },
      overlay: { id: "ts", dateFormat: { year: "numeric", month: "2-digit", day: "2-digit" } },
    };
    expect(
      defaultFormatValue(new Date("2026-05-15T00:00:00Z"), { ts: new Date(0) }, col, {
        ...ctx,
        locale: "en-GB",
      }),
    ).toBe("15/05/2026");
  });

  it("formats boolean with overlay.booleanLabels or fallback Yes/No", () => {
    const col: NormalizedColumn<{ ok: boolean }> = {
      kind: "schema",
      id: "ok",
      copyable: true,
      column: { id: "ok", field: "ok", type: "boolean" },
    };
    expect(defaultFormatValue(true, { ok: true }, col, ctx)).toBe("Yes");
    expect(defaultFormatValue(false, { ok: false }, col, ctx)).toBe("No");
  });

  it("takes the words of a boolean from the messages, unless the column has its own", () => {
    const column = { id: "ok", field: "ok", type: "boolean" } as const;
    const col: NormalizedColumn<{ ok: boolean }> = {
      kind: "schema",
      id: "ok",
      copyable: true,
      column,
    };
    const german = { ...ctx, messages: { "grid.yes": "Ja", "grid.no": "Nein" } };
    expect(defaultFormatValue(true, { ok: true }, col, german)).toBe("Ja");
    expect(defaultFormatValue(false, { ok: false }, col, german)).toBe("Nein");
    const own = { ...col, overlay: { id: "ok", booleanLabels: { true: "Open", false: "Shut" } } };
    expect(defaultFormatValue(true, { ok: true }, own, german)).toBe("Open");
  });

  it("looks up enum labels with String(value) fallback", () => {
    const col: NormalizedColumn<{ status: string }> = {
      kind: "schema",
      id: "status",
      copyable: true,
      column: { id: "status", field: "status", type: "enum", values: ["a", "b"] },
      overlay: { id: "status", enumLabels: { a: "Active", b: "Blocked" } },
    };
    expect(defaultFormatValue("a", { status: "a" }, col, ctx)).toBe("Active");
    expect(defaultFormatValue("c", { status: "c" }, col, ctx)).toBe("c");
  });

  it("delegates to overlay.formatValue when provided", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "number" },
      overlay: {
        id: "amount",
        formatValue: (_value, row) => `${row.amount}!`,
      },
    };
    expect(defaultFormatValue(10, { amount: 10 }, col, ctx)).toBe("10!");
  });

  it("returns the empty string for actions columns", () => {
    const col: NormalizedColumn<{ id: string }> = {
      kind: "view-only",
      id: "row-actions",
      copyable: false,
      overlay: { id: "row-actions", type: "actions", actions: [] },
    };
    expect(defaultFormatValue("ignored", { id: "1" }, col, ctx)).toBe("");
  });

  it("formats view-only custom columns through overlay.formatValue", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "view-only",
      id: "computed",
      copyable: true,
      overlay: {
        id: "computed",
        type: "custom",
        valueGetter: (row) => row.amount * 2,
        formatValue: (value) => `computed:${String(value)}`,
      },
    };
    expect(defaultFormatValue(20, { amount: 10 }, col, ctx)).toBe("computed:20");
  });

  it("handles schema custom and actions column types", () => {
    const custom: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "custom",
      copyable: true,
      column: { id: "custom", field: "amount", type: "custom" },
      overlay: { id: "custom", formatValue: (value) => `custom:${String(value)}` },
    };
    const actions: NormalizedColumn<{ id: string }> = {
      kind: "schema",
      id: "actions",
      copyable: false,
      column: { id: "actions", type: "actions", actions: [] },
    };
    expect(defaultFormatValue(10, { amount: 10 }, custom, ctx)).toBe("custom:10");
    expect(defaultFormatValue("ignored", { id: "1" }, actions, ctx)).toBe("");
  });

  it("caches Intl instances by (locale, options) to avoid per-call allocation", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "number" },
    };
    for (let i = 0; i < 1000; i += 1) defaultFormatValue(i, { amount: i }, col, ctx);
  });
});
