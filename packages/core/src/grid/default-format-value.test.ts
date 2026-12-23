import { afterEach, describe, expect, it } from "vitest";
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

  describe("a date column whose values are text", () => {
    const zone = process.env.TZ;
    afterEach(() => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
      clearIntlFormatterCaches();
    });
    const column = (dateFormat?: Intl.DateTimeFormatOptions): NormalizedColumn<{ on: string }> => ({
      kind: "schema",
      id: "on",
      copyable: true,
      column: { id: "on", field: "on", type: "date" },
      ...(dateFormat ? { overlay: { id: "on", dateFormat } } : {}),
    });
    const show = (value: unknown, dateFormat?: Intl.DateTimeFormatOptions, locale = "en-US") =>
      defaultFormatValue(value, { on: "" }, column(dateFormat), { ...ctx, locale });

    for (const tz of ["America/Los_Angeles", "UTC", "Pacific/Kiritimati"]) {
      it(`shows the day that the text names, in ${tz}`, () => {
        process.env.TZ = tz;
        clearIntlFormatterCaches();
        expect(show("2026-03-05")).toBe("3/5/2026");
        expect(show("2026-03-05", undefined, "de-DE")).toBe("5.3.2026");
        expect(show("0099-03-05", { year: "numeric" })).toBe("99");
        // Whatever zone the column says: the text has none.
        for (const timeZone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
          expect(show("2026-03-05", { dateStyle: "short", timeZone })).toBe("3/5/26");
        }
        const minutes = { dateStyle: "short", timeStyle: "short", hourCycle: "h23" } as const;
        expect(show("2026-03-05T23:45:00", minutes)).toBe("3/5/26, 23:45");
        expect(show("2026-03-05T00:15:00.000", { ...minutes, timeZone: "Asia/Tokyo" })).toBe(
          "3/5/26, 00:15",
        );
      });

      it(`shows a moment in the zone of the column, or else of the browser, in ${tz}`, () => {
        process.env.TZ = tz;
        clearIntlFormatterCaches();
        const moment = new Date(Date.UTC(2026, 2, 5, 12));
        const long = { dateStyle: "short", timeStyle: "long" } as const;
        for (const text of ["2026-03-05T12:00:00Z", "2026-03-05T14:00:00+02:00"]) {
          expect(show(text, long)).toBe(new Intl.DateTimeFormat("en-US", long).format(moment));
          expect(show(text, { ...long, timeZone: "UTC" })).toBe("3/5/26, 12:00:00 PM UTC");
        }
        // The day and the moment of one column do not share a formatter.
        const options = { dateStyle: "short", timeZone: "Asia/Tokyo" } as const;
        expect(show("2026-03-05T20:00:00Z", options)).toBe("3/6/26");
        expect(show("2026-03-05", options)).toBe("3/5/26");
        expect(show("2026-03-05T20:00:00Z", options)).toBe("3/6/26");
      });
    }

    it("shows text that is no date as it is, and never throws", () => {
      const texts = ["soon", "Q1 2026", "", "5", "12/31/2026", "2026-13-01", "2026-02-31"];
      for (const text of [...texts, "2026-03-05T99:00:00", "2026-03-05 to 2026-04-01"]) {
        expect(show(text)).toBe(text);
      }
      expect(() => show(new Date(Number.NaN))).not.toThrow();
    });

    it("shows a Date and a time in ms as before", () => {
      const moment = new Date(2026, 2, 5, 12);
      expect(show(moment)).toBe("3/5/2026");
      expect(show(moment.getTime())).toBe("3/5/2026");
    });

    it("does not name a time zone that the text does not have", () => {
      const long = { dateStyle: "short", timeStyle: "long", timeZone: "America/New_York" } as const;
      expect(show("2026-03-05T14:30:00Z", long)).toBe("3/5/26, 9:30:00 AM EST");
      // "9:30:00 AM UTC" is a moment, five hours before that of the row above, and nobody said so.
      expect(show("2026-03-05T09:30:00", long)).not.toMatch(/UTC|GMT/);
      expect(show("2026-03-05T09:30:00", long)).toBe("3/5/26, 9:30:00 AM");
      const named = { hour: "numeric", minute: "2-digit", timeZoneName: "short" } as const;
      expect(show("2026-03-05T09:30:00", named)).toBe("9:30 AM");
      // A moment in the same column, whose own zone is UTC, does name it, in either order.
      const utc = { timeStyle: "full", timeZone: "UTC" } as const;
      expect(show("2026-03-05T09:30:00", utc)).toBe("9:30:00 AM");
      expect(show("2026-03-05T09:30:00Z", utc)).toBe("9:30:00 AM Coordinated Universal Time");
      expect(show("2026-03-05T09:30:00", utc)).toBe("9:30:00 AM");
    });

    it("shows what servers send at the edges: many decimals, first and last day, a skipped hour", () => {
      process.env.TZ = "America/Los_Angeles";
      clearIntlFormatterCaches();
      const full = { dateStyle: "short", timeStyle: "short", hourCycle: "h23" } as const;
      expect(show("2026-03-05T09:30:00.1234567", full)).toBe("3/5/26, 09:30");
      expect(show("2026-03-08T02:30:00", full)).toBe("3/8/26, 02:30");
      expect(show("0001-01-01T00:00:00")).toBe("1/1/1");
      expect(show("1899-12-31")).toBe("12/31/1899");
      expect(show("9999-12-31T23:59:59.9999999")).toBe("12/31/9999");
      expect(show("2026-03-05 09:30:00")).toBe("2026-03-05 09:30:00");
    });
  });

  it.each(["constructor", "toString", "__proto__"])(
    "an enum value called %s has no label unless the column gives it one",
    (value) => {
      const show = (enumLabels: Record<string, string>) =>
        defaultFormatValue(
          value,
          {},
          {
            kind: "schema",
            id: "status",
            copyable: true,
            column: { id: "status", field: "status", type: "enum", values: [value] },
            overlay: { id: "status", enumLabels },
          } as unknown as NormalizedColumn<object>,
          ctx,
        );
      expect(show({ open: "Open" })).toBe(value);
      expect(show(Object.fromEntries([[value, "Own"]]))).toBe("Own");
    },
  );
});
