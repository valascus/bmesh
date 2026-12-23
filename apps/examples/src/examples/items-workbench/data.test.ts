import { parseDecimal, sumByDimension } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import { linesOf, makeItems } from "./data";

const { bank, ledger } = makeItems();
const all = [...bank, ...ledger];
const SCALE = { GBP: 2, EUR: 2, USD: 2, JPY: 0 };

describe("the fixtures of the Items page (R-PRO-51)", () => {
  it("are the same rows each time, about 4,500 of them", () => {
    expect(makeItems()).toEqual({ bank, ledger });
    expect([bank.length, ledger.length]).toMatchInlineSnapshot(`
      [
        2256,
        2276,
      ]
    `);
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
  });

  it("hold amounts as decimal strings with the decimals of their currency", () => {
    for (const { amount, currency } of all) {
      const parsed = parseDecimal(amount);
      expect(parsed.ok && parsed.value.scale, `${amount} ${currency}`).toBe(SCALE[currency]);
    }
  });

  it("split an item into lines that add up to it, with the remainder on the last line", () => {
    const parents = all.filter(({ childCount }) => childCount > 0);
    expect(parents.length).toBeGreaterThan(20);
    for (const parent of parents) {
      const lines = linesOf(parent);
      expect(lines).toHaveLength(parent.childCount);
      const [sum] = sumByDimension(lines, { value: (l) => l.amount, by: (l) => l.currency });
      expect(sum).toMatchObject({ dimension: parent.currency, value: parent.amount });
      expect(new Set(lines.slice(0, -1).map(({ amount }) => amount)).size).toBe(1);
    }
  });
});
