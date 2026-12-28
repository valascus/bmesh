/**
 * Selection in the random soak (see fetch/soak.harness.ts): gestures, query changes under every policy,
 * refreshes, live patches, rows that change groups, stops and failing requests, compared with
 * `SelectionOracle`. `SOAK_SEEDS`, `SOAK_STEPS`, `SOAK_ONLY` and `SOAK_TRACE` work as in fetch/soak.test.ts.
 */
import { describe, expect, it } from "vitest";
import { soak, type Config } from "../fetch/soak.harness";
import { Sel } from "./sel";

const base: Config = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 14,
  rows: 150,
  regions: 8,
  accounts: 6,
  faults: true,
  extended: true,
  select: {},
  counts: true,
};
const one: Config = { ...base, groupBy: ["region"] };
const two: Config = { ...base, groupBy: ["region", "account"] };
export const configs: Record<string, Config> = {
  "flat, narrow": { ...base, maxPage: 20 },
  "flat, follow": { ...base, select: Sel.policies.itemsPage },
  "flat, replace-layer": { ...base, select: { rangeMode: "replace-layer" } },
  "flat, replace-layer, no row ids": {
    ...base,
    select: { rangeMode: "replace-layer" },
    counts: false,
  },
  "two levels, replace-layer": { ...two, select: Sel.policies.financePane },
  "two levels, replace-layer, scoped getRows": {
    ...two,
    select: Sel.policies.financePane,
    native: false,
  },
  "flat, replace-layer, small pages": {
    ...base,
    select: { rangeMode: "replace-layer" },
    maxPage: 20,
  },
  "one level, replace-layer, small pages": {
    ...one,
    select: { rangeMode: "replace-layer" },
    maxPage: 10,
  },
  "flat, clear": { ...base, select: { onQueryChange: "clear" } },
  "flat, clear if described": { ...base, select: { onQueryChange: "clear-if-described" } },
  "flat, follow, no server count": {
    ...base,
    select: Sel.policies.itemsPage,
    counts: false,
  },
  "flat, follow, approximate count": {
    ...base,
    select: Sel.policies.itemsPage,
    count: "approximate",
  },
  "flat cursor, follow": { ...base, select: Sel.policies.itemsPage, pagination: "cursor" },
  "one level, narrow": one,
  "one level, follow": { ...one, select: Sel.policies.itemsPage, maxPage: 10 },
  "one level, follow, no server count": {
    ...one,
    select: Sel.policies.itemsPage,
    counts: false,
  },
  "one level, finance pane": { ...one, select: Sel.policies.financePane },
  "two levels, follow": { ...two, select: Sel.policies.itemsPage },
  "two levels, follow, no server count": {
    ...two,
    select: Sel.policies.itemsPage,
    counts: false,
  },
  "two levels, inline children": { ...two, select: Sel.policies.itemsPage, inline: true },
  "two levels, scoped getRows": { ...two, native: false, shared: true },
  "two levels, cursor": { ...two, pagination: "cursor", native: false },
  "flat, follow, child rows": { ...base, select: Sel.policies.itemsPage, lines: true },
  "one level, follow, child rows": { ...one, select: Sel.policies.itemsPage, lines: true },
  "one level, groups not counted": { ...one, select: Sel.policies.itemsPage, uncounted: true },
  "two levels, groups not counted": { ...two, uncounted: true },
  "deferred: flat, narrow": { ...base, deferred: true },
  "deferred: flat, replace-layer, small pages": {
    ...base,
    deferred: true,
    select: { rangeMode: "replace-layer" },
    maxPage: 20,
  },
  "deferred: told: flat, narrow": { ...base, deferred: true, told: true, faults: false },
  "deferred: two levels, follow": { ...two, deferred: true, select: Sel.policies.itemsPage },
  "one level, null keys": { ...base, groupBy: ["desk"], select: Sel.policies.itemsPage },
};

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const [from, to] = (env.SOAK_SEEDS ?? "1-5").split("-").map(Number) as [number, number];
const steps = Number(env.SOAK_STEPS ?? 40);

describe("Selection soak", () => {
  const total = { made: 0, read: 0, selected: 0 };
  const actions = { made: 0, ready: 0 };
  for (const [name, config] of Object.entries(configs)) {
    if (env.SOAK_ONLY && !name.includes(env.SOAK_ONLY)) continue;
    it(`${name}: seeds ${from}-${to}, ${steps} steps each`, async () => {
      const failures: string[] = [];
      for (let seed = from; seed <= to; seed += 1) {
        const out = await soak(config, seed, steps);
        for (const key of ["made", "read", "selected"] as const) total[key] += out.ranges[key];
        for (const key of ["made", "ready"] as const) actions[key] += out.actions[key];
        if (out.failure !== undefined)
          failures.push(
            `seed ${seed} step ${out.steps}: ${out.failure}${env.SOAK_TRACE ? `\n    ${out.trace.join("\n    ")}` : ""}`,
          );
      }
      console.log(`${name}: ${to - from + 1} seeds, ${failures.length} failed`);
      expect(failures.join("\n")).toBe("");
    }, 580_000);
  }
  // The word of a row that came between its ends was still on its way when the user made the range.
  it("a range leaves out a row that the grid hears of later: seed 7162", async () => {
    const out = await soak(configs["deferred: flat, replace-layer, small pages"]!, 7162, 40);
    expect(out.failure).toBeUndefined();
  });
  // The model gave a row a value at random, and the next real one was lower: the grid was right to show it.
  it("an apply that brings a newer value is not taken for an older one: seed 920315", async () => {
    const out = await soak(configs["deferred: flat, narrow"]!, 920315, 40);
    expect(out.failure).toBeUndefined();
  });
  // Groups that were asked for before a deletion landed between its patch and the frame that applies it.
  it("a count that a patch has just made wrong is not said to be exact: seed 910081", async () => {
    const out = await soak(configs["two levels, groups not counted"]!, 910081, 40);
    expect(out.failure).toBeUndefined();
  });
  // The model sent an invalidate past an older patch that was on its way: what comes last is the newest.
  it("a server that keeps the order of its messages leaves no old value in a ticked row: seed 830000265", async () => {
    const out = await soak(configs["deferred: flat, narrow"]!, 830000265, 40);
    expect(out.failure).toBeUndefined();
  });
  // Another mode shows what waits, and the rows are read again: a range that is being read cannot be judged.
  it("a range ends with an error when the app shows what waits meanwhile: seed 820000155", async () => {
    const out = await soak(configs["deferred: two levels, follow"]!, 820000155, 40);
    expect(out.failure).toBeUndefined();
  });
  // The model did not know a last place of the screen for which nothing is drawn: a newer list is read for it.
  it("the end of the screen is a gap when the list goes on: seed 860001543", async () => {
    const out = await soak(configs["deferred: flat, narrow"]!, 860001543, 40);
    expect(out.failure).toBeUndefined();
  });
  // A soak that never reads a gap says nothing about how gaps are read.
  it("reads rows for at least a third of its Shift-ranges, and some of them are selected", () => {
    console.log(`ranges ${JSON.stringify(total)}`);
    if (env.SOAK_ONLY) return;
    expect(total.read).toBeGreaterThan(total.made / 3);
    expect(total.selected).toBeGreaterThan(total.read / 5);
    console.log(`actions ${JSON.stringify(actions)}`);
    expect(actions.ready).toBeGreaterThan(actions.made / 3);
  });
});
