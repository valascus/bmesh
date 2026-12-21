/**
 * T-BN-06 — Virtualizer at 2,000,000 rows (32 px, scaled domain) with 10,000 random height
 * overrides in the Fenwick tree. Run: `bun run bench`.
 */
import { bench, describe } from "vitest";
import { createVirtualizer } from "@bmesh/core";

const ROWS = 2_000_000;
const OVERRIDES = 10_000;

/** Seeded PRNG (mulberry32): the same overrides and probes on every run. */
const rng = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const r = rng(6);
const overrides = new Map<number, number>();
while (overrides.size < OVERRIDES)
  overrides.set(Math.floor(r() * ROWS), 32 + Math.floor(r() * 300));

const v = createVirtualizer({ rowHeight: 32, viewportHeight: 800 });
v.setCount(ROWS);
v.setOverrides(overrides);

const PROBES = 4096;
const indices = Array.from({ length: PROBES }, () => Math.floor(r() * ROWS));
const pixels = Array.from({ length: PROBES }, () => r() * v.totalHeight());
const physical = Array.from({ length: PROBES }, () => r() * 9_999_000);

let sink = 0;

describe("T-BN-06 virtualizer 2M rows, 10k overrides", () => {
  let a = 0;
  bench("offsetOf", () => {
    sink += v.offsetOf(indices[a++ & (PROBES - 1)] ?? 0);
  });

  let b = 0;
  bench("indexAt", () => {
    sink += v.indexAt(pixels[b++ & (PROBES - 1)] ?? 0);
  });

  let c = 0;
  bench("setScrollTop + window(10) (jump)", () => {
    v.setScrollTop(physical[c++ & (PROBES - 1)] ?? 0);
    sink += v.window(10).firstIndex;
  });

  let d = 0;
  bench("setScrollTop + window(10) (100 px wheel tick)", () => {
    v.setScrollTop(v.scrollTop() + ((d++ & 1023) < 512 ? 100 : -100));
    sink += v.window(10).firstIndex;
  });

  let e = 0;
  bench("setOverride (point update)", () => {
    v.setOverride(indices[e++ & (PROBES - 1)] ?? 0, 40 + (e & 63));
  });

  bench(
    "setOverrides (O(n) rebuild)",
    () => {
      v.setOverrides(overrides);
    },
    { iterations: 20 },
  );
});

export { sink };
