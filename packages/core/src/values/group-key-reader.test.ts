/** The key of a group and the filter that finds its rows are two sides of one reading (INV-22). */
import { describe, expect, it } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import { rowTest } from "../filtering/evaluate-filter";
import { groupKeyReader } from "./read-value";

interface Row {
  readonly v: unknown;
}

const generator = (seed: number) => {
  let a = seed;
  return (below: number): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
};

const zones = ["UTC", "Europe/Lisbon", "America/New_York", "Asia/Kolkata", "Pacific/Apia"];
/** Around a change of the clock in Lisbon and in New York, before 1970, and any day. */
const starts = ["2026-03-29", "2026-10-25", "2026-11-01", "1955-11-05", "2026-07-14"];
const pad = (value: number): string => String(value).padStart(2, "0");

const valueOf = (pick: (below: number) => number, type: string): unknown => {
  const shared = [null, undefined, "", "x", "X", Number.NaN, 0, -0, 1, "1", true][pick(20)];
  if (shared !== undefined) return shared;
  if (type === "date") {
    const day = starts[pick(starts.length)]!;
    const time = `${pad(pick(4))}:${pad(30 * pick(2))}`;
    const at = Date.parse(`${day}T${time}:00Z`);
    return [
      day,
      `${day}T${time}`,
      `${day} ${time}:00`,
      `${day}T${time}:00.0005`,
      `${day}T${time}:00Z`,
      `${day}T${time}:00+01:00`,
      new Date(at),
      at,
      "2026-02-31",
      new Date(8.64e15),
      Date.UTC(12026, pick(3)),
      new Date(-8.64e15),
    ][pick(12)];
  }
  const whole = ["1", "10", "12345678901234567", "0", "-1", "900719925474099"][pick(6)]!;
  const text = `${whole}${["", ".0", ".00", ".5", ".50", ".05"][pick(6)]!}`;
  return [
    text,
    Number(text),
    BigInt(whole),
    { toString: () => text },
    new Date(Number(whole) % 1000),
  ][pick(5)];
};

describe("groupKeyReader", () => {
  const [from = 1, to = from] = (process.env.BMESH_KEY_SEEDS ?? "1-200").split("-").map(Number);
  it(`two values have one key exactly when the filter with that key finds both: seeds ${from}-${to}`, () => {
    let equal = 0;
    for (let seed = from; seed <= to; seed += 1) {
      const pick = generator(seed);
      const type = ["date", "date", "currency", "number", "string", "custom"][pick(6)]!;
      const timeZone = zones[pick(zones.length)]!;
      const columns = [{ id: "v", field: "v", type, timeZone }] as unknown as ColumnDef<Row>[];
      const keyOf = groupKeyReader({ type, timeZone });
      const values = Array.from({ length: 14 }, () => valueOf(pick, type));
      const keys = values.map(keyOf);
      // A year without four digits has a `Date` as its key.
      const same = (a: unknown, b: unknown): boolean =>
        a instanceof Date ? b instanceof Date && +a === +b : Object.is(a, b);
      for (const [i, key] of keys.entries()) {
        const say = `seed ${seed}, ${type} in ${timeZone}: ${String(values[i])} is ${String(key)}`;
        expect(same(keyOf(key), key), `${say}, and its key another one`).toBe(true);
        const finds = rowTest<Row>(
          { kind: "predicate", predicate: { field: "v", op: "eq", value: key } },
          { columns },
        );
        for (const [j, value] of values.entries()) {
          const isSame = same(keys[j], key);
          if (isSame && i !== j) equal += 1;
          expect(finds({ v: value }), `${say}; ${String(value)} is ${String(keys[j])}`).toBe(
            isSame,
          );
        }
      }
    }
    expect(equal).toBeGreaterThan(to - from);
  });
});
