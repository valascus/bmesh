import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MetricEntry } from "../metrics.ts";
import {
  formatResults,
  hasPinnedPage,
  inTurns,
  judge,
  mergeRounds,
  parseBuild,
  planSteps,
  slowCores,
  stamp,
  type RoundFiles,
} from "./plan.ts";

const REFERENCE = { name: "reference", commit: "d8fbb8ddb56959629758bd760681d6c835e26454" };
const NOW = { name: "now", commit: "1111111111111111111111111111111111111111" };

describe("the steps of a quiet run", () => {
  it("takes the builds in turns, forwards and backwards", () => {
    expect(inTurns(["a", "b", "c"], 1)).toEqual(["a", "b", "c"]);
    expect(inTurns(["a", "b", "c"], 2)).toEqual(["c", "b", "a"]);
    const steps = planSteps([REFERENCE, NOW], { grid: 2, group: 1, scroll: 2 });
    expect(steps.map((step) => step.id)).toEqual([
      "build reference",
      "build now",
      "commits reference",
      "commits now",
      "grid 1 reference",
      "group 1 reference",
      "grid 1 now",
      "group 1 now",
      "scroll 1",
      "grid 2 now",
      "grid 2 reference",
      "scroll 2",
    ]);
  });

  it("measures the page with a pinned column only when a build has it", () => {
    const ids = planSteps([NOW], { grid: 0, group: 0, scroll: 2 }, true).map((step) => step.id);
    expect(ids.slice(2)).toEqual(["scroll 1", "pinned 1", "scroll 2", "pinned 2"]);
    const host = (path: string) => readFileSync(path, "utf8");
    expect(hasPinnedPage(host("apps/examples/perf/bmesh-host.tsx"))).toBe(true);
    expect(hasPinnedPage(host("apps/examples/perf/finance-split-host.tsx"))).toBe(false);
  });

  it("measures keys and pastes in the builds that have the page", () => {
    const rounds = { grid: 2, group: 0, scroll: 0 };
    const steps = planSteps([REFERENCE, NOW], rounds, false, (build) => build.name === "now");
    expect(steps.filter((step) => step.kind === "editing").map((step) => step.id)).toEqual([
      "editing 1 now",
      "editing 2 now",
    ]);
  });

  it("reads a build as name=commit, or a commit that is its own name", () => {
    expect(parseBuild("now=HEAD~1")).toEqual({ name: "now", ref: "HEAD~1" });
    expect(parseBuild("d8fbb8d")).toEqual({ name: "d8fbb8d", ref: "d8fbb8d" });
    for (const bad of ["a b=HEAD", "../x=HEAD", "now=", "now=--all", "feat/x"]) {
      expect(() => parseBuild(bad), bad).toThrow("name=commit");
    }
  });

  it("leaves out cores that are half as fast, not the ones that are a little slower", () => {
    const ms = [10, 10, 11, 10, 13, 13, 13, 14, 13, 13, 13, 13, 13, 13, 26, 27];
    expect(slowCores(ms)).toEqual([14, 15]);
    expect(slowCores([10, 10, 10, 10])).toEqual([]);
  });
});

const round = (expand: number, floor: number, p50 = 1.6): RoundFiles => ({
  "browser-finance-split-grouped.json": {
    group: {
      groupsOfRows: {
        expand: { workMs: expand },
        collapse: { workMs: 10 },
        floor: { workMs: floor },
      },
    },
  },
  "scroll-trace.json": { grid: { p50 }, floor: { p50: 1 }, overFloor: { p50 } },
});

describe("the numbers of a quiet run", () => {
  it("names the build in every file, and compares with the reference of the same round", () => {
    const stamped = stamp(round(50, 20), NOW, { build: REFERENCE, files: round(40, 20) });
    expect(stamped["scroll-trace.json"]).toMatchObject({ build: NOW });
    expect(stamped["browser-finance-split-grouped.json"]).toMatchObject({
      build: NOW,
      reference: { commit: REFERENCE.commit, rowsExpandWorkMs: 40 },
      group: { overFloor: { expand: 2.5, collapse: 0.5 } },
    });
  });

  it("takes the median of each value, and of the ratios to the floor of each round", () => {
    const rounds = [round(50, 20, 1.5), round(60, 20, 1.9), round(40, 10, 1.6)].map((files) =>
      stamp(files, NOW, undefined),
    );
    const merged = mergeRounds(rounds);
    expect(merged["browser-finance-split-grouped.json"]).toMatchObject({
      rounds: 3,
      build: NOW,
      group: { groupsOfRows: { expand: { workMs: 50 } }, overFloor: { expand: 3 } },
    });
    expect(merged["scroll-trace.json"]).toMatchObject({ overFloor: { p50: 1.6 } });
  });

  it("takes the largest round of a count that may not happen, and says that the limit is missed", () => {
    const scroll = (forcedLayouts: number, longTasks: number, p50: number): RoundFiles => ({
      "scroll-trace.json": { grid: { p50 }, floor: { p50: 1 }, forcedLayouts, cpuMs: 10 * p50 },
      "browser-bmesh.json": { scroll: { "vertical 1 row/frame": { longTasks, p50 } } },
    });
    // One round of five is bad, and it is not the first.
    const rounds = [1, 2, 3, 4, 5].map((n) => scroll(n === 4 ? 1 / 120 : 0, n === 2 ? 1 : 0, n));
    const merged = mergeRounds(rounds);
    expect(merged["scroll-trace.json"]).toMatchObject({
      forcedLayouts: 1 / 120,
      overFloor: { p50: 3 },
      cpuMs: 30,
    });
    expect(merged["browser-bmesh.json"]).toMatchObject({
      scroll: { "vertical 1 row/frame": { longTasks: 1, p50: 3 } },
    });
    const { failures } = judge({
      "PF-SCROLL": {
        status: "measured",
        values: { forcedLayouts: merged["scroll-trace.json"]!.forcedLayouts as number },
        source: "test",
      },
    });
    expect(failures.filter((text) => /^PF-SCROLL.*forcedLayouts/.test(text))).toHaveLength(1);
  });

  it("does not lose a number because the first round has none", () => {
    const failed = { "browser-bmesh.json": { mountMs: { "flat 100k": { error: "timeout" } } } };
    const good = { "browser-bmesh.json": { mountMs: { "flat 100k": 90 } } };
    expect(mergeRounds([failed, good])["browser-bmesh.json"]).toMatchObject({
      mountMs: { "flat 100k": 90 },
    });
  });
});

describe("the table and the verdict", () => {
  const mount = (ms: number, commit?: number): Record<string, MetricEntry> => ({
    "PF-MOUNT": {
      status: "measured",
      values: { ms, ...(commit === undefined ? {} : { toFirstRowsCommitMs: commit }) },
      source: "test",
    },
  });

  it("names every build, marks the judged one, and shows medians with their range", () => {
    const table = formatResults(
      [
        { build: REFERENCE, metrics: mount(120, 50), rounds: [mount(118, 50), mount(125, 50)] },
        { build: NOW, metrics: mount(90, 61), rounds: [mount(88, 60), mount(97)] },
      ],
      "now",
    ).split("\n");
    expect(table[0]).toMatch(/reference d8fbb8d {2,}now 1111111 \(judged\)/);
    const line = (key: string) => table.find((text) => text.startsWith(`PF-MOUNT ${key} `));
    expect(line("ms")).toMatch(/100 +120 \(118-125\) +90 \(88-97\) +met$/);
    expect(line("toFirstRowsCommitMs")).toMatch(/61 \(60-60, 1 runs\) +MISSED$/);
    expect(table.find((text) => text.startsWith("PF-FOCUS scriptingMs"))).toMatch(/NO NUMBER$/);
  });

  it("fails every limit without a number", () => {
    const { failures } = judge(mount(90));
    expect(failures).toContain("PF-MOUNT: toFirstRowsCommitMs was not measured (limit 60)");
    expect(failures).toContain("PF-SCROLL: gating metric has no current data");
  });
});
