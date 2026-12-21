import { describe, expect, it } from "vitest";
import {
  currencyScale,
  formatDecimal,
  formatMoney,
  parseDecimal,
  splitMoney,
  sumByDimension,
} from "./money";

const mulberry32 = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Item {
  readonly amount: string | null;
  readonly currency: string | null;
}

describe("money (INV-10, R-PRO-01, R-PRO-51)", () => {
  it("T-VM-01: formats at the currency scale (GBP/EUR/USD 2, JPY 0)", () => {
    expect(currencyScale("GBP")).toBe(2);
    expect(currencyScale("eur")).toBe(2);
    expect(currencyScale("USD")).toBe(2);
    expect(currencyScale("JPY")).toBe(0);
    expect(currencyScale("XYZ")).toBe(2);
    expect(currencyScale("JPY", { JPY: 2 })).toBe(2);
    expect(formatMoney("12.5", { currency: "GBP" })).toBe("12.50");
    expect(formatMoney("1200", { currency: "JPY" })).toBe("1,200");
    expect(formatMoney("1200.00", { currency: "JPY" })).toBe("1,200");
    // Extra digits round half away from zero, exactly.
    expect(formatMoney("0.005", { currency: "USD" })).toBe("0.01");
    expect(formatMoney("-0.005", { currency: "USD" })).toBe("\u22120.01");
  });

  it("T-VM-02: groups thousands per locale", () => {
    expect(formatMoney("1234567.89", { currency: "EUR" })).toBe("1,234,567.89");
    expect(formatMoney("1234567.89", { currency: "EUR", locale: "de-DE" })).toBe("1.234.567,89");
    expect(formatMoney("123456789012345678901.25", { currency: "GBP" })).toBe(
      "123,456,789,012,345,678,901.25",
    );
  });

  it("T-VM-03: negatives use U+2212, never a hyphen", () => {
    const text = formatMoney("-1234.5", { currency: "GBP" });
    expect(text).toBe("\u22121,234.50");
    expect(text).not.toContain("-");
  });

  it("T-VM-04: empty values display as an en dash", () => {
    expect(formatMoney(null, { currency: "GBP" })).toBe("\u2013");
    expect(formatMoney(undefined, { currency: "GBP" })).toBe("\u2013");
    expect(formatMoney("", { currency: "GBP" })).toBe("\u2013");
    expect(formatMoney("  ", { currency: "GBP" })).toBe("\u2013");
  });

  it("T-VM-05: parseDecimal is exact to 10 dp and rejects floats and garbage", () => {
    expect(parseDecimal("-1234.50")).toEqual({ ok: true, value: { minor: -123450n, scale: 2 } });
    expect(parseDecimal("0.0000000001")).toEqual({ ok: true, value: { minor: 1n, scale: 10 } });
    expect(parseDecimal(" 7 ")).toEqual({ ok: true, value: { minor: 7n, scale: 0 } });
    expect(parseDecimal("12.5", 2)).toEqual({ ok: true, value: { minor: 1250n, scale: 2 } });
    expect(parseDecimal("99999999999999999999.99")).toEqual({
      ok: true,
      value: { minor: 9999999999999999999999n, scale: 2 },
    });
    for (const bad of [0.1, 12, "1e5", "1,000.00", "12.", ".5", "--1", "abc", "", "NaN", null]) {
      const result = parseDecimal(bad);
      expect(result.ok, String(bad)).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("validation");
    }
    expect(parseDecimal("0.00000000001").ok).toBe(false); // 11 dp
    expect(parseDecimal("1.234", 2).ok).toBe(false); // never silently rounds
    expect(formatDecimal(-5n, 2)).toBe("-0.05");
    expect(formatDecimal(5n, 0)).toBe("5");
  });

  it("T-AG-02: sums per currency exactly, one line per currency sorted by code (E-117, E-121)", () => {
    const items: Item[] = [
      { amount: "10.10", currency: "USD" },
      { amount: "0.20", currency: "GBP" },
      { amount: "90071992547409.91", currency: "USD" }, // 9007199254740991 minor units
      { amount: "90071992547409.91", currency: "USD" },
      { amount: null, currency: "EUR" },
      { amount: "0.1", currency: "GBP" },
      { amount: "-5", currency: null },
    ];
    const sums = sumByDimension(items, { value: (r) => r.amount, by: (r) => r.currency });
    expect(sums).toEqual([
      { dimension: "GBP", value: "0.30", count: 2 },
      { dimension: "USD", value: "180143985094829.92", count: 3 },
      { dimension: null, value: "-5", count: 1 },
    ]);
    // Beyond Number.MAX_SAFE_INTEGER minor units, still exact.
    expect(BigInt("18014398509482992")).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
    // Several dimensions (OD-3 B).
    expect(
      sumByDimension(
        [
          { side: "bank", amount: "1.00", currency: "GBP" },
          { side: "bank", amount: "2.00", currency: "GBP" },
        ],
        { value: (r) => r.amount, by: (r) => [r.side, r.currency] },
      ),
    ).toEqual([{ dimension: "bank", dimensions: ["bank", "GBP"], value: "3.00", count: 2 }]);
    expect(() =>
      sumByDimension([{ amount: "x", currency: "GBP" }], {
        value: (r) => r.amount,
        by: (r) => r.currency,
      }),
    ).toThrow(RangeError);
  });

  it("T-AG-02: no float drift across 10,000 random decimal sums (BigInt reference)", () => {
    const random = mulberry32(20261221);
    const currencies = ["EUR", "GBP", "JPY", "USD"];
    const reference = new Map<string, bigint>();
    const items: Item[] = [];
    for (let index = 0; index < 10_000; index++) {
      const currency = currencies[Math.floor(random() * currencies.length)] as string;
      const scale = currencyScale(currency);
      const magnitude = BigInt(Math.floor(random() * 1e12));
      const minor = random() < 0.3 ? -magnitude : magnitude;
      reference.set(currency, (reference.get(currency) ?? 0n) + minor);
      items.push({ amount: formatDecimal(minor, scale), currency });
    }
    const sums = sumByDimension(items, { value: (r) => r.amount, by: (r) => r.currency });
    expect(sums.map((entry) => entry.dimension)).toEqual(currencies);
    for (const entry of sums) {
      const currency = entry.dimension as string;
      expect(entry.value).toBe(
        formatDecimal(reference.get(currency) ?? 0n, currencyScale(currency)),
      );
    }
  });

  it("T-AG-03: JPY sums and formats at 0 dp (E-118)", () => {
    const sums = sumByDimension(
      [
        { amount: "1200", currency: "JPY" },
        { amount: "-300", currency: "JPY" },
      ],
      { value: (r) => r.amount, by: (r) => r.currency },
    );
    expect(sums).toEqual([{ dimension: "JPY", value: "900", count: 2 }]);
    expect(formatMoney(sums[0]?.value, { currency: "JPY" })).toBe("900");
    expect(formatMoney("-1234567", { currency: "JPY" })).toBe("\u22121,234,567");
  });

  it("R-PRO-51: splits by integer division in minor units, remainder on the last line", () => {
    expect(splitMoney("100.00", 3)).toEqual({ ok: true, value: ["33.33", "33.33", "33.34"] });
    expect(splitMoney("-100.00", 3)).toEqual({ ok: true, value: ["-33.33", "-33.33", "-33.34"] });
    expect(splitMoney("1000", 3, { currency: "JPY" })).toEqual({
      ok: true,
      value: ["333", "333", "334"],
    });
    expect(splitMoney("0.05", 2, { currency: "GBP" })).toEqual({
      ok: true,
      value: ["0.02", "0.03"],
    });
    expect(splitMoney("1.5", 2, { currency: "GBP" })).toEqual({
      ok: true,
      value: ["0.75", "0.75"],
    });
    expect(splitMoney("1.00", 0).ok).toBe(false);
    expect(splitMoney("1.001", 2, { currency: "GBP" }).ok).toBe(false);
  });
});
