// @vitest-environment happy-dom
/** Soak in React. `SOAK_SEEDS=from-to` and `SOAK_ONLY=name` narrow it. */
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Sel } from "@bmesh/core";
import { stubLayout, viewSoak, type ViewConfig } from "./soak.harness";

const base: ViewConfig = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 14,
  rows: 200,
  regions: 12,
  accounts: 8,
  faults: false,
  renderer: false,
};
const configs: Record<string, ViewConfig> = {
  "flat, text only": base,
  "flat, custom renderer": { ...base, renderer: true },
  "one level, text only": { ...base, groupBy: ["region"] },
  "one level, custom renderer": { ...base, groupBy: ["region"], renderer: true },
  "two levels, text only": { ...base, groupBy: ["region", "account"] },
  "three levels, null keys": { ...base, groupBy: ["region", "account", "desk"], regions: 5 },
  "flat cursor": { ...base, pagination: "cursor" },
  "selection, flat": { ...base, select: {}, counts: true },
  "selection, flat, follow": {
    ...base,
    select: Sel.policies.itemsPage,
    counts: true,
    renderer: true,
  },
  "selection, two levels": {
    ...base,
    groupBy: ["region", "account"],
    select: Sel.policies.itemsPage,
  },
  "flat, child rows": { ...base, lines: true },
  "flat, child rows, custom renderer": { ...base, lines: true, renderer: true },
  "one level, child rows": { ...base, lines: true, groupBy: ["region"] },
};
afterEach(cleanup);
// happy-dom does not parse escaped attribute selectors.
beforeAll(() => void stubLayout());
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const [from, to] = (env.SOAK_SEEDS ?? "1-4").split("-").map(Number) as [number, number];

describe("Soak in React", () => {
  for (const [name, config] of Object.entries(configs)) {
    if (env.SOAK_ONLY && !name.includes(env.SOAK_ONLY)) continue;
    // The gestures are checked on many seeds without React (selection.soak.test.ts).
    const short = config.select !== undefined && env.SOAK_SEEDS === undefined;
    const last = short ? from : to;
    const steps = Number(env.SOAK_STEPS ?? (short ? 25 : 40));
    it(`${name}: seeds ${from}-${last}, ${steps} steps each`, async () => {
      const failures: string[] = [];
      for (let seed = from; seed <= last; seed += 1) {
        const out = await viewSoak(config, seed, steps);
        cleanup();
        if (out.failure !== undefined)
          failures.push(`seed ${seed} step ${out.step}: ${out.failure}\n    ${out.trace}`);
      }
      expect(failures.join("\n")).toBe("");
    }, 540_000);
  }
});
