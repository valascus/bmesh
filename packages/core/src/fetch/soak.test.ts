/**
 * Soak (see soak.harness.ts). The suite runs a few seeds of every view;
 * `SOAK_SEEDS=1-40` runs the reviewer's, `SOAK_STEPS`, `SOAK_ONLY=name` and `SOAK_TRACE=1`
 * narrow and explain it.
 */
import { describe, expect, it } from "vitest";
import { soak, type Config } from "./soak.harness";

const base: Config = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 14,
  rows: 400,
  regions: 30,
  accounts: 25,
  faults: true,
};
const reviewed: Record<string, Config> = {
  "flat offset": base,
  "flat offset, shared scheduler": { ...base, shared: true },
  "flat offset, capped page": { ...base, cap: 13 },
  "flat offset, no count": { ...base, count: "none" },
  "flat offset, approximate count": { ...base, count: "approximate" },
  "flat offset, one block per request": { ...base, maxPage: 10 },
  "flat offset, one block per request, shared": { ...base, maxPage: 10, shared: true },
  "flat offset, detail rows": { ...base, detail: true },
  "one level, detail rows": { ...base, groupBy: ["region"], detail: true },
  "two levels, detail rows": { ...base, groupBy: ["region", "account"], detail: true },
  "flat cursor": { ...base, pagination: "cursor", rows: 150 },
  "flat cursor, shared scheduler": { ...base, pagination: "cursor", rows: 150, shared: true },
  "one level": { ...base, groupBy: ["region"] },
  "one level, shared scheduler": { ...base, groupBy: ["region"], shared: true },
  "one level, scoped getRows": { ...base, groupBy: ["region"], native: false },
  "one level, capped page": { ...base, groupBy: ["region"], cap: 13 },
  "one level, one block per request": { ...base, groupBy: ["region"], maxPage: 10 },
  "two levels, one block per request": {
    ...base,
    groupBy: ["region", "account"],
    maxPage: 10,
    shared: true,
  },
  "two levels": { ...base, groupBy: ["region", "account"] },
  "two levels, shared scheduler": { ...base, groupBy: ["region", "account"], shared: true },
  "two levels, scoped getRows": { ...base, groupBy: ["region", "account"], native: false },
  "two levels, inline children": { ...base, groupBy: ["region", "account"], inline: true },
  "two levels, no count": { ...base, groupBy: ["region", "account"], count: "none" },
  "two levels, approximate count": {
    ...base,
    groupBy: ["region", "account"],
    count: "approximate",
  },
  "grouped cursor": { ...base, groupBy: ["region"], pagination: "cursor", native: false },
  "grouped cursor, two levels": {
    ...base,
    groupBy: ["region", "account"],
    pagination: "cursor",
    native: false,
    shared: true,
  },
};

/** Child rows: toggles, retries, patches to parents, and parents that move or vanish. */
const lines: Record<string, Config> = {
  "flat offset, child rows": { ...base, lines: true },
  "flat offset, child rows, shared scheduler": { ...base, lines: true, shared: true },
  "flat offset, child and detail rows": { ...base, lines: true, detail: true },
  "flat offset, no count, child rows": { ...base, lines: true, count: "none" },
  "flat cursor, child rows": { ...base, lines: true, pagination: "cursor", rows: 150 },
  "one level, child rows": { ...base, lines: true, groupBy: ["region"] },
  "two levels, child and detail rows, shared scheduler": {
    ...base,
    lines: true,
    detail: true,
    shared: true,
    groupBy: ["region", "account"],
  },
  "one level, inline children, child rows": {
    ...base,
    lines: true,
    inline: true,
    groupBy: ["region"],
  },
};

/** Patches that come after an answer which contained what they announce (D-P3-30). */
const counted: Record<string, Config> = Object.fromEntries(
  Object.entries({
    "flat offset": base,
    "flat offset, no count": { ...base, count: "none" as const, rows: 150 },
    "flat offset, approximate count": { ...base, count: "approximate" as const, rows: 150 },
    "flat offset, approximate count, one block per request": {
      ...base,
      count: "approximate" as const,
      rows: 150,
      maxPage: 10,
    },
    "flat cursor": { ...base, pagination: "cursor" as const, rows: 150 },
    "one level, approximate count": {
      ...base,
      groupBy: ["region"],
      count: "approximate" as const,
      regions: 3,
    },
    "one level, no count": { ...base, groupBy: ["region"], count: "none" as const, regions: 3 },
  }).map(([name, config]) => [`counted: ${name}`, { ...config, extended: true, counted: true }]),
);

/** Live changes wait until the app shows them (P8, D-21). */
const deferred: Record<string, Config> = Object.fromEntries(
  Object.entries({
    "flat offset": { ...base, maxPage: 20 },
    "flat offset, one block per request, shared": { ...base, maxPage: 10, shared: true },
    "flat offset, no count": { ...base, count: "none" as const, rows: 150, maxPage: 20 },
    "flat offset, approximate count": { ...base, count: "approximate" as const, maxPage: 20 },
    "flat offset, detail rows": { ...base, maxPage: 20, detail: true },
    "flat offset, child rows": { ...base, maxPage: 20, lines: true },
    "flat cursor": { ...base, pagination: "cursor" as const, rows: 150, maxPage: 20 },
    "one level": { ...base, groupBy: ["region"], regions: 8 },
    "two levels": { ...base, groupBy: ["region", "account"] },
    "one level, inline children": { ...base, groupBy: ["region"], inline: true },
    "grouped cursor": {
      ...base,
      groupBy: ["region"],
      pagination: "cursor" as const,
      native: false,
    },
    "told: flat offset": { ...base, maxPage: 20, told: true, faults: false },
    "told: flat offset, capped page": { ...base, cap: 13, told: true, faults: false },
    "told: flat offset, no count": {
      ...base,
      count: "none" as const,
      maxPage: 20,
      told: true,
      faults: false,
    },
    "told: flat cursor": {
      ...base,
      pagination: "cursor" as const,
      maxPage: 20,
      told: true,
      faults: false,
    },
    "told: one level": { ...base, groupBy: ["region"], regions: 8, told: true, faults: false },
  }).map(([name, config]) => [`deferred: ${name}`, { ...config, extended: true, deferred: true }]),
);

/** Ids that clash, a groupBy that is refused or ignored, sorts and failed refreshes (third review). */
const odd: Record<string, Config> = Object.fromEntries(
  Object.entries({
    "flat offset": base,
    "flat offset, child rows": { ...base, lines: true },
    "flat offset, child and detail rows": { ...base, lines: true, detail: true },
    "flat offset, approximate count, child rows": {
      ...base,
      lines: true,
      count: "approximate" as const,
    },
    "one level, child rows": { ...base, lines: true, groupBy: ["region"] },
    "one level, scoped getRows": { ...base, groupBy: ["region"], native: false },
    "two levels, child rows, shared scheduler": {
      ...base,
      lines: true,
      shared: true,
      groupBy: ["region", "account"],
    },
    "two levels, inline children": { ...base, groupBy: ["region", "account"], inline: true },
    "grouped cursor, child rows": {
      ...base,
      lines: true,
      groupBy: ["region"],
      pagination: "cursor" as const,
      native: false,
    },
  }).map(([name, config]) => [`odd: ${name}`, { ...config, extended: true, odd: true }]),
);

/** The default of the grid: another query starts at its top (T-VZ-17). The others keep the place. */
const top: Record<string, Config> = Object.fromEntries(
  Object.entries({
    ...odd,
    "flat cursor": { ...base, pagination: "cursor" as const, rows: 150, extended: true },
    "deferred: flat offset": deferred["deferred: flat offset"]!,
    "deferred: one level": deferred["deferred: one level"]!,
  }).map(([name, config]) => [`top: ${name}`, { ...config, top: true }]),
);

/** An estimate that is too low must not hide rows (D-P3-34). */
const low = { ...base, count: "approximate" as const, estimate: 0.8 };
const tooLow: Record<string, Config> = Object.fromEntries(
  Object.entries({
    "flat offset": low,
    "flat offset, one block per request, shared": { ...low, maxPage: 10, shared: true },
    "flat offset, child rows": { ...low, lines: true },
    "flat offset, late patches": { ...low, rows: 150, extended: true, counted: true },
    "flat cursor": { ...low, pagination: "cursor" as const, rows: 150 },
    "one level": { ...low, groupBy: ["region"], regions: 3 },
    "one level, late patches": {
      ...low,
      groupBy: ["region"],
      regions: 3,
      extended: true,
      counted: true,
    },
    "two levels": { ...low, groupBy: ["region", "account"] },
    "two levels, scoped getRows": { ...low, groupBy: ["region", "account"], native: false },
    "two levels, inline children": { ...low, groupBy: ["region", "account"], inline: true },
  }).map(([name, config]) => [`${name}, approximate count, too low`, config]),
);

/** An adapter that hands out cursors and answers with fewer rows than it was asked for. */
const cut = { ...base, pagination: "cursor" as const, cap: 13 };
const cutCursor: Record<string, Config> = Object.fromEntries(
  Object.entries({
    "flat cursor, capped page": { ...cut, rows: 150 },
    "flat cursor, capped page, few rows": { ...cut, rows: 55 },
    "flat cursor, capped page, no count": { ...cut, rows: 150, count: "none" as const },
    "grouped cursor, capped page": { ...cut, groupBy: ["region"], regions: 8, native: false },
  }).flatMap(([name, config]): [string, Config][] => [
    [name, { ...config, extended: true }],
    [`deferred: ${name}`, { ...config, extended: true, deferred: true }],
    [
      `deferred: told: ${name}`,
      { ...config, extended: true, deferred: true, told: true, faults: false },
    ],
  ]),
);

const three = { ...base, groupBy: ["region", "account", "desk"], regions: 8, accounts: 6 };
/** Every reviewed view once more with late patches, moves, focus and stops, and the views it left out. */
export const configs: Record<string, Config> = {
  ...reviewed,
  ...lines,
  ...counted,
  ...deferred,
  ...odd,
  ...top,
  ...tooLow,
  ...cutCursor,
  ...Object.fromEntries(
    Object.entries({
      ...reviewed,
      ...lines,
      "three levels": three,
      "three levels, scoped getRows": { ...three, native: false },
      "three levels, inline children": { ...three, inline: true },
      "three levels, approximate count": { ...three, count: "approximate" as const },
      "three levels, cursor": { ...three, pagination: "cursor" as const, native: false },
      "one level, null keys": { ...base, groupBy: ["desk"] },
      "one level, null keys, scoped getRows": { ...base, groupBy: ["desk"], native: false },
    }).map(([name, config]) => [`extended: ${name}`, { ...config, extended: true }]),
  ),
};

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const [from, to] = (env.SOAK_SEEDS ?? "1-5").split("-").map(Number) as [number, number];
const steps = Number(env.SOAK_STEPS ?? 60);

describe("Soak", () => {
  for (const [name, config] of Object.entries(configs)) {
    if (env.SOAK_ONLY && !name.includes(env.SOAK_ONLY)) continue;
    it(`${name}: seeds ${from}-${to}, ${steps} steps each`, async () => {
      const failures: string[] = [];
      let requests = 0;
      let compared = 0;
      for (let seed = from; seed <= to; seed += 1) {
        const out = await soak({ ...config, more: true, counting: true }, seed, steps);
        requests += out.requests;
        compared += out.compared;
        if (out.failure !== undefined)
          failures.push(
            `${name}: seed ${seed} step ${out.steps}: ${out.failure}${env.SOAK_TRACE ? `\n    ${out.trace.join("\n    ")}` : ""}`,
          );
      }
      console.log(
        `${name}: ${to - from + 1} seeds, ${requests} requests, ${failures.length} failed`,
      );
      expect(failures.join("\n")).toBe("");
      if (config.deferred) expect(compared / (to - from + 1)).toBeGreaterThan(steps);
    }, 120_000);
  }

  // Seeds that found a defect, at 100 steps.
  const found: readonly (readonly [string, number])[] = [
    ["counted: flat offset", 41016],
    ["flat cursor", 82017],
    ["two levels, approximate count", 41049],
    ["flat offset, late patches, approximate count, too low", 90042],
    ["flat offset, late patches, approximate count, too low", 90544],
    ["flat offset, detail rows", 1002],
    ["extended: flat offset, no count", 7084],
    ["extended: flat offset, no count", 20167],
    ["extended: flat offset, no count", 70216],
    ["extended: flat offset, approximate count", 80233],
    ["extended: flat cursor, shared scheduler", 20086],
    ["extended: two levels, no count", 5107],
    ["extended: two levels, no count", 7002],
    ["two levels, no count", 60022],
    ["extended: two levels, inline children", 40134],
    ["extended: three levels, approximate count", 40071],
    ["counted: flat offset, approximate count", 205],
    ["counted: flat offset, approximate count, one block per request", 331],
    ["counted: flat offset, approximate count, one block per request", 97],
    ["counted: flat offset, approximate count, one block per request", 254],
    ["counted: flat offset, approximate count, one block per request", 977],
    ["counted: one level, no count", 40129],
    // The deferred live mode: a repeated page that was kept; an old error taken for the one of the
    // apply (twice); a refresh whose pages were from before and after a change.
    ["deferred: flat offset, detail rows", 16],
    ["deferred: one level", 115],
    ["deferred: two levels", 115],
    ["deferred: told: one level", 36],
    // A page read again for its cursor showed new values; detail rows hid a gap on screen.
    ["deferred: grouped cursor", 11045],
    ["deferred: flat offset, detail rows", 10052],
    ["deferred: flat offset, one block per request, shared", 41],
    ["deferred: told: flat offset, no count", 14014],
    ["deferred: flat offset, no count", 14016],
    // A page of a newer list failed: the blank ones next to it loaded for ever.
    ["deferred: grouped cursor", 15023],
    ["deferred: one level, inline children", 15018],
    // The last row of the list was in the block before the one of its number: taken for a blank place.
    ["deferred: flat offset", 17010],
    // A page asked for a second time, for a change that crossed it, was cut short: rows were missing.
    ["deferred: flat cursor", 18060],
    // One page after an apply landed and gave up the last row, and the one that had it did not fit.
    ["deferred: flat offset, detail rows", 19049],
  ];
  for (const [name, seed] of env.SOAK_SEEDS === undefined ? found : []) {
    it(`${name}: seed ${seed} stays fixed`, async () => {
      expect((await soak(configs[name]!, seed, 100)).failure).toBeUndefined();
    });
  }
  // With the steps that came later. A page of a grouped refresh took a change for told that another
  // page of it had been answered before.
  const foundLater: typeof found = [
    ["deferred: told: flat offset, capped page", 30004],
    // A row came between the two parts of a page that the server cut short: it was there twice.
    ["deferred: told: flat offset, capped page", 60050],
    // An apply took the last loaded row away, and one that nobody had told of was left.
    ["deferred: flat offset, no count", 60125],
    // Scrolling up in a cursor view: no piece of what was missing started at a known cursor.
    ["deferred: told: flat cursor", 100031],
    // Reading the list of groups failed, and nothing asked for the children that waited for it.
    ["one level, inline children, child rows", 83029],
    // A refresh that had waited ran after an apply that had read everything.
    ["deferred: one level, inline children", 82029],
    // A sort past the end stopped one row above it.
    ["odd: flat offset, approximate count, child rows", 92368],
    // Not of the grid: the check took no account of a page above the screen that failed late.
    ["extended: two levels, one block per request", 130198],
    // Nor these: the count that is read a second after the last insert was taken for unrest.
    ["flat cursor, shared scheduler", 130142],
    ["top: flat cursor", 130194],
    ["counted: flat cursor", 130208],
  ];
  for (const [name, seed] of env.SOAK_SEEDS === undefined ? foundLater : []) {
    it(`${name}: seed ${seed} stays fixed`, async () => {
      expect((await soak({ ...configs[name]!, more: true }, seed, 100)).failure).toBeUndefined();
    });
  }
  // As `SOAK_SEEDS` runs them.
  const foundLast: typeof found = [
    // A change waited for the frame, or a request in the queue, and the wrong one of them was the newer.
    ["two levels, inline children", 30000100],
    ["top: flat cursor", 100000035],
    ["extended: flat offset, child rows, shared scheduler", 60000102],
    // A row was in both parts of a page that the server had cut short.
    ["flat cursor, capped page, no count", 30000049],
    ["flat cursor, capped page, few rows", 70000020],
    // Rows with open lines landed above the window, and pushed rows into it that nobody asked for.
    ["flat offset, child rows, shared scheduler", 730000030],
    // The count of a group had a row that none of its cursor pages has: its place loaded for ever.
    ["deferred: grouped cursor", 730000120],
    // The estimate left out a row that a refresh had kept right behind it.
    ["flat offset, late patches, approximate count, too low", 530054],
    // An apply took a loaded row away, and the page with the next one was refused: the end stayed blank.
    ["deferred: flat offset, no count", 80000194],
    // The first page of a sort had a row in both of its parts: one of the two places loaded for ever.
    ["deferred: told: flat cursor, capped page, few rows", 820000142],
    // Each subgroup of an open group had become empty: a refresh did not read the ones that came since.
    ["extended: three levels, inline children", 820000104],
    // What came inline was not noted as seen: a page that was read later cut the list at a low estimate.
    ["two levels, inline children, approximate count, too low", 850000296],
    // A change while a request waited in the shared scheduler: its answer was taken for miscounted.
    ["extended: flat offset, child rows, shared scheduler", 850000253],
  ];
  for (const [name, seed] of env.SOAK_SEEDS === undefined ? foundLast : []) {
    it(`${name}: seed ${seed} stays fixed`, async () => {
      const config = { ...configs[name]!, more: true, counting: true };
      expect((await soak(config, seed, 60)).failure).toBeUndefined();
    });
  }
});
