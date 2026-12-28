import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUNDLE_CAPS, PERF_BUDGETS, SIZE_SLACK, budgetById, type PerfBudget } from "./budgets.ts";
import {
  buildsIn,
  budgetsInForce,
  bundleBaselineMetrics,
  comparePerf,
  formatTable,
  parseArgs,
} from "./compare-perf.ts";
import { extractMetrics, type MetricEntry, type PerfSnapshot } from "./metrics.ts";

const measured = (values: Record<string, number>): MetricEntry => ({
  status: "measured",
  values,
  source: "test",
});

const snapshot = (metrics: Record<string, MetricEntry>): PerfSnapshot => ({
  schema: 1,
  metrics,
});

const budgets: readonly PerfBudget[] = [
  {
    id: "PF-GATE",
    metric: "gating timing",
    budget: "p95 <= 10",
    unit: "ms",
    limits: { p95: 10 },
    regressionKey: "p95",
    measuredBy: ["T-PF-00"],
    gatePhase: "P0",
    gating: true,
  },
  {
    id: "PF-INFO",
    metric: "non-gating timing",
    budget: "p95 <= 10",
    unit: "ms",
    limits: { p95: 10 },
    regressionKey: "p95",
    measuredBy: ["T-PF-00"],
    gatePhase: "P2",
    gating: false,
  },
  {
    id: "PF-SIZE",
    metric: "relative size",
    budget: "+10%",
    unit: "bytes",
    limits: {},
    relativeLimits: { bytes: 0.1 },
    regressionKey: null,
    measuredBy: ["T-BN-07"],
    gatePhase: "P0",
    gating: true,
  },
];

const options = { maxRegression: 0.15, budgets };

describe("budgets data", () => {
  it("has unique ids and gates PF-BUNDLE (never off), the P1 fetch metrics, the green P2 and P3 metrics and the PF-MOUNT regression gate (10.5(2))", () => {
    const ids = PERF_BUDGETS.map((budget) => budget.id);
    expect(new Set(ids).size).toBe(ids.length);
    const gated = PERF_BUDGETS.filter((budget) => budget.gating).map((budget) => budget.id);
    expect([...gated].sort()).toEqual(
      [
        "PF-BUNDLE",
        "PF-BUNDLE-PAGE",
        "PF-BUNDLE-COLUMNS",
        "PF-BUNDLE-OPT-IN",
        "PF-BUNDLE-EDITING",
        "PF-BUNDLE-CANARY",
        "PF-MOUNT",
        "PF-BURST",
        "PF-SELECTALL-1M",
        "PF-FETCH-0",
        "PF-FETCH-DUP",
        "PF-FETCH-QUERY",
        "PF-COMMITS",
        "PF-CELLS",
        "PF-OVERSCAN",
        "PF-DOM",
        "PF-DRAG",
        "PF-JUMP",
        "PF-LEAK",
        "PF-FETCH-REFRESH",
        "PF-MEM",
        "PF-EXPANDALL",
      ].sort(),
    );
    for (const budget of PERF_BUDGETS) {
      // Gates turn on in their owning phase (§10.5(2)); later-phase metrics stay off.
      // The product page gates since P8-c landed (council r7, X3).
      if (budget.id === "PF-BUNDLE-PAGE") continue;
      // The columns page since P8-d landed (council r8, Z3).
      if (["PF-BUNDLE-COLUMNS", "PF-BUNDLE-OPT-IN"].includes(budget.id)) continue;
      // Editing since the council gave it ceilings (r10, Z3).
      if (budget.id === "PF-BUNDLE-EDITING") continue;
      // A count that does not depend on the computer: since the release audit (item 16).
      if (budget.id === "PF-EXPANDALL") continue;
      if (!["P0", "P1", "P2", "P3", "P5"].includes(budget.gatePhase)) {
        expect(budget.gating).toBe(false);
      }
    }
  });

  it("PF-BUNDLE gates (a) and (b) at their caps with the +2% ratchet, and both canaries gate", () => {
    const bundle = budgetById("PF-BUNDLE")!;
    expect(bundle.gating).toBe(true);
    expect(bundle.limits).toEqual({
      bCoreOnlyGzipBytes: 60 * 1024,
      aTypicalGzipBytes: 115_978,
    });
    expect(bundle.relativeLimits).toEqual({ bCoreOnlyGzipBytes: 0.02, aTypicalGzipBytes: 0.02 });
    const canary = budgetById("PF-BUNDLE-CANARY")!;
    expect(canary.gating).toBe(true);
    expect(canary.limits).toEqual({
      canaryReactGzipBytes: 3.5 * 1024,
      canaryCoreGzipBytes: 0.5 * 1024,
    });
  });

  it("PF-MOUNT has a regression gate, and the limits of council r8 (Z2) on a quiet computer", () => {
    const mount = budgetById("PF-MOUNT")!;
    expect(mount.gating).toBe(true);
    expect(mount.regressionKey).toBe("ms");
    expect(mount.limits).toEqual({ ms: 100, toFirstRowsCommitMs: 60 });
  });

  it("the timing budgets are the ones that need a quiet computer", () => {
    const quiet = PERF_BUDGETS.filter((budget) => budget.quietGate).map((budget) => budget.id);
    expect(quiet.sort()).toEqual(
      [
        "PF-SCROLL",
        "PF-HSCROLL",
        "PF-FOCUS",
        "PF-SELECT",
        "PF-GROUP",
        "PF-PATCH",
        "PF-MOUNT",
        "PF-TYPE",
        "PF-PASTE",
      ].sort(),
    );
  });

  it("holds a key to 2 ms of script, and a paste of 500 x 10 to 50 ms and one commit", () => {
    expect(budgetById("PF-TYPE")!.limits).toEqual({ scriptingMs: 2 });
    expect(budgetById("PF-PASTE")!.limits).toEqual({ commits: 1, scriptingMs: 50 });
  });

  it("holds a stream of cell patches to 4 ms of script per frame and no render", () => {
    expect(budgetById("PF-PATCH")!.limits).toEqual({ flushMsPerFrame: 4, reactRenders: 0 });
  });

  it("holds the opening of a group with rows to council r8 (Z1), and no time to paint of PF-SELECT", () => {
    expect(budgetById("PF-GROUP")!.limits).toEqual({
      groupsExpandWorkMs: 16,
      groupsCollapseWorkMs: 16,
      rowsExpandWorkMs: 60,
      rowsExpandOverReference: 1.15,
      rowsCollapseOverFloor: 2,
      cellsLeftOut: 0,
    });
    expect(budgetById("PF-SELECT")!.limits).toEqual({ scriptingMs: 4, selectAllScriptingMs: 4 });
    expect(budgetById("PF-SELECT")!.regressionKey).toBeNull();
  });

  it("pins the P1 fetch counts exactly", () => {
    expect(budgetById("PF-FETCH-0")?.exact).toEqual({ rowGroupRequests: 0 });
    expect(budgetById("PF-FETCH-DUP")?.exact).toEqual({ duplicateFetches: 0 });
    expect(budgetById("PF-FETCH-QUERY")?.exact).toEqual({
      queryChangedRequests: 1,
      queryChangedRequestsMin: 1,
    });
  });
});

describe("comparePerf", () => {
  const baseline = snapshot({
    "PF-GATE": measured({ p95: 8 }),
    "PF-INFO": measured({ p95: 8 }),
    "PF-SIZE": measured({ bytes: 1000 }),
  });

  it("passes when within budget and within regression tolerance", () => {
    const result = comparePerf(
      baseline,
      {
        "PF-GATE": measured({ p95: 9 }),
        "PF-INFO": measured({ p95: 9 }),
        "PF-SIZE": measured({ bytes: 1090 }),
      },
      options,
    );
    expect(result.failures).toEqual([]);
    expect(result.rows.map((row) => row.status)).toEqual(["ok", "ok", "ok"]);
  });

  it("fails a gating metric above its absolute budget", () => {
    const result = comparePerf(
      snapshot({ "PF-GATE": measured({ p95: 11 }) }),
      {
        "PF-GATE": measured({ p95: 11.5 }),
        "PF-SIZE": measured({ bytes: 1 }),
      },
      options,
    );
    expect(result.failures.join("\n")).toContain("PF-GATE: p95 11.5 exceeds budget 10");
    expect(result.rows[0]?.status).toBe("BREACH");
  });

  it("fails a gating metric on a p95 regression above the threshold", () => {
    const result = comparePerf(
      baseline,
      { "PF-GATE": measured({ p95: 9.5 }), "PF-SIZE": measured({ bytes: 1000 }) },
      options,
    );
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("PF-GATE: p95 regressed +18.75%");
    expect(result.rows[0]?.status).toBe("REGRESSION");
  });

  it("honours --max-regression", () => {
    const current = { "PF-GATE": measured({ p95: 9.5 }), "PF-SIZE": measured({ bytes: 1000 }) };
    expect(comparePerf(baseline, current, { ...options, maxRegression: 0.2 }).failures).toEqual([]);
  });

  it("only warns for non-gating metrics", () => {
    const result = comparePerf(
      baseline,
      {
        "PF-GATE": measured({ p95: 8 }),
        "PF-INFO": measured({ p95: 50 }),
        "PF-SIZE": measured({ bytes: 1000 }),
      },
      options,
    );
    expect(result.failures).toEqual([]);
    expect(result.warnings.some((warning) => warning.includes("PF-INFO"))).toBe(true);
    expect(result.rows.find((row) => row.id === "PF-INFO")?.status).toBe("warn");
  });

  it("fails relative limits (bundle growth) vs the baseline", () => {
    const result = comparePerf(
      baseline,
      { "PF-GATE": measured({ p95: 8 }), "PF-SIZE": measured({ bytes: 1101 + SIZE_SLACK }) },
      options,
    );
    expect(result.failures.join("\n")).toContain("PF-SIZE: bytes 2125 exceeds baseline 1000 + 10%");
  });

  it("fails a gating metric that has no current data", () => {
    const result = comparePerf(baseline, {}, options);
    expect(result.failures.join("\n")).toContain("PF-GATE: gating metric has no current data");
    expect(result.rows.find((row) => row.id === "PF-INFO")?.status).toBe("not-measured");
  });

  it("does not regress-check metrics missing from the baseline", () => {
    const result = comparePerf(
      snapshot({}),
      { "PF-GATE": measured({ p95: 9 }), "PF-SIZE": measured({ bytes: 5 }) },
      options,
    );
    expect(result.failures).toEqual([]);
  });

  it("surfaces flags as warnings", () => {
    const result = comparePerf(
      baseline,
      {
        "PF-GATE": { ...measured({ p95: 8 }), flags: ["reopen"] },
        "PF-SIZE": measured({ bytes: 1000 }),
      },
      options,
    );
    expect(result.warnings).toContain("PF-GATE: flagged reopen");
  });

  it("prints a table with every budget row", () => {
    const result = comparePerf(baseline, { "PF-GATE": measured({ p95: 9 }) }, options);
    const table = formatTable(result);
    for (const id of ["PF-GATE", "PF-INFO", "PF-SIZE"]) expect(table).toContain(id);
    expect(table.split("\n")).toHaveLength(2 + budgets.length);
  });
});

describe("exact counts (10.4)", () => {
  const countBudgets: readonly PerfBudget[] = [
    {
      id: "PF-COUNT",
      metric: "exact count",
      budget: "exactly 1",
      unit: "count",
      limits: { requests: 1 },
      exact: { requests: 1 },
      regressionKey: null,
      measuredBy: ["T-PF-10"],
      gatePhase: "P1",
      gating: true,
    },
  ];
  const run = (values: Record<string, number>) =>
    comparePerf(
      snapshot({}),
      { "PF-COUNT": measured(values) },
      { maxRegression: 0.15, budgets: countBudgets },
    );

  it("passes on the pinned value", () => {
    expect(run({ requests: 1 }).failures).toEqual([]);
  });

  it("fails below the pinned value (0 is not 'exactly 1')", () => {
    const result = run({ requests: 0 });
    expect(result.failures).toEqual(["PF-COUNT: requests 0 is not exactly 1"]);
    expect(result.rows[0]?.status).toBe("BREACH");
  });

  it("fails above the pinned value, once", () => {
    expect(run({ requests: 2 }).failures).toEqual(["PF-COUNT: requests 2 is not exactly 1"]);
  });

  it("fails when the pinned key was not measured", () => {
    expect(run({ other: 1 }).failures).toEqual([
      "PF-COUNT: requests was not measured (expected exactly 1)",
    ]);
  });

  it("shows the exact pin in the budget column", () => {
    expect(formatTable(run({ requests: 1 }))).toContain("requests==1");
  });
});

describe("--quiet", () => {
  const quietBudgets: readonly PerfBudget[] = [
    { ...budgets[1]!, id: "PF-QUIET", limits: { p95: 10, p50: 5 }, quietGate: true },
    { ...budgets[0]!, id: "PF-BOTH", limits: { p95: 10 }, quietGate: true },
  ];
  const run = (current: Record<string, Record<string, number>>, quiet: boolean) =>
    comparePerf(
      snapshot({ "PF-BOTH": measured({ p95: 11 }) }),
      Object.fromEntries(Object.entries(current).map(([id, values]) => [id, measured(values)])),
      { maxRegression: 0.15, budgets: quietBudgets, quiet },
    );
  const good = { "PF-QUIET": { p95: 9, p50: 4 }, "PF-BOTH": { p95: 9 } };

  it("passes when every limit has a number and is met", () => {
    const result = run(good, true);
    expect(result.failures).toEqual([]);
    expect(result.rows.map((row) => row.gate)).toEqual(["gating", "gating"]);
  });

  it("makes the limits binding, and without it they warn", () => {
    const slow = { ...good, "PF-QUIET": { p95: 12, p50: 4 } };
    expect(run(slow, true).failures).toEqual(["PF-QUIET: p95 12 exceeds budget 10"]);
    const loud = run(slow, false);
    expect(loud.failures).toEqual([]);
    expect(loud.warnings).toEqual(["PF-QUIET: p95 12 exceeds budget 10"]);
    expect(loud.rows[0]).toMatchObject({ gate: "quiet only", status: "warn" });
  });

  it("fails on a missing number and on a missing metric, only with the flag", () => {
    const gaps = { "PF-QUIET": { p95: 9 }, "PF-BOTH": { p95: 9 } };
    expect(run(gaps, true).failures).toEqual(["PF-QUIET: p50 was not measured (limit 5)"]);
    expect(run(gaps, false).failures).toEqual([]);
    const { "PF-QUIET": _, ...without } = good;
    expect(run(without, true).failures).toEqual(["PF-QUIET: gating metric has no current data"]);
    expect(run(without, false).failures).toEqual([]);
  });

  it("keeps the regression check of a gating budget without the flag, and warns of its limit", () => {
    const over = run({ ...good, "PF-BOTH": { p95: 12 } }, false);
    expect(over.failures).toEqual([]);
    expect(over.warnings).toEqual(["PF-BOTH: p95 12 exceeds budget 10"]);
    expect(over.rows[1]).toMatchObject({ gate: "regression", status: "warn" });
    const worse = run({ ...good, "PF-BOTH": { p95: 13 } }, false);
    expect(worse.failures).toEqual([expect.stringContaining("p95 regressed +18.18%")]);
    expect(worse.rows[1]?.status).toBe("REGRESSION");
  });
});

describe("the numbers of `bun run bench`", () => {
  it("are read from the JSON report of vitest", () => {
    const task = (name: string, p99: number) => ({ name, latency: { mean: p99 / 2, p99 } });
    const names = [
      "selectAll + count + toFilter (1M rows)",
      "5,000 cell patches (visible rows) + flush",
    ];
    const assertionResults = names.map((name) => ({ benchmarks: [{ tasks: [task(name, 2)] }] }));
    const dir = mkdtempSync(join(tmpdir(), "bmesh-bench-"));
    try {
      const report = JSON.stringify({ testResults: [{ assertionResults }] });
      writeFileSync(join(dir, "core-bench.json"), report);
      const found = extractMetrics(dir);
      expect(found["PF-SELECTALL-1M"]).toMatchObject({ status: "measured", values: { ms: 2 } });
      expect(found["PF-BURST"]).toMatchObject({ values: { mean: 1, p99: 2 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("PF-GROUP from a grouped run", () => {
  const extract = (grouped: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "bmesh-group-"));
    try {
      writeFileSync(join(dir, "browser-finance-split-grouped.json"), JSON.stringify(grouped));
      const entry = extractMetrics(dir)["PF-GROUP"]!;
      if (entry.status !== "measured") throw new Error("not measured");
      return entry;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const groupsOfRows = {
    expand: { workMs: 48, cells: 351 },
    collapse: { workMs: 20, cells: 0 },
    floor: { workMs: 20, cells: 351 },
  };

  it("compares with the reference build that the council named, and with no other", () => {
    const of = (commit: string) =>
      extract({ group: { groupsOfRows }, reference: { commit, rowsExpandWorkMs: 40 } }).values;
    expect(of("32b6733700001d6edd410f59a45659989dd4d3c1").rowsExpandOverReference).toBe(1.2);
    expect(of("9b2cba4").rowsExpandOverReference).toBeUndefined();
    expect(extract({ group: { groupsOfRows } }).values.rowsExpandOverReference).toBeUndefined();
  });

  it("reports the floor, its ratio with the target, and the cells", () => {
    const { values, flags } = extract({ group: { groupsOfRows } });
    expect(values).toMatchObject({ rowsExpandOverFloor: 2.4, floorWorkMs: 20, cells: 351 });
    expect(values).toMatchObject({ rowsCollapseOverFloor: 1, cellsLeftOut: 0 });
    expect(flags).toEqual(["rows-open-above-2x-floor-target"]);
  });

  it("takes the ratio of the rounds when a quiet run has it", () => {
    const overFloor = { expand: 1.9, collapse: 0.9 };
    const { values, flags } = extract({ group: { groupsOfRows, overFloor } });
    expect(values).toMatchObject({ rowsExpandOverFloor: 1.9, rowsCollapseOverFloor: 0.9 });
    expect(flags).toBeUndefined();
  });
});

describe("parseArgs", () => {
  it("parses the documented CLI flags", () => {
    expect(
      parseArgs(["--baseline", "b.json", "--current", "res", "--max-regression", "0.2"]),
    ).toEqual({
      baseline: "b.json",
      bundleBaseline: "perf/bundle-baseline.json",
      current: "res",
      maxRegression: 0.2,
      quiet: false,
    });
    expect(parseArgs(["--quiet", "--current", "res"])).toMatchObject({
      quiet: true,
      current: "res",
    });
  });

  it("rejects a bad --max-regression", () => {
    expect(() => parseArgs(["--max-regression", "abc"])).toThrow();
  });
});

describe("PF-BUNDLE v2 (consumer bundle) through comparePerf", () => {
  const bundleBudgets = PERF_BUDGETS.filter((budget) => budget.id.startsWith("PF-BUNDLE"));
  const bundleBaseline = snapshot({
    "PF-BUNDLE": measured({ bCoreOnlyGzipBytes: 44_000, aTypicalGzipBytes: 82_000 }),
    "PF-BUNDLE-CANARY": measured({ canaryReactGzipBytes: 2_400, canaryCoreGzipBytes: 130 }),
  });
  const page = (bytes = 117_000) => measured({ productPageGzipBytes: bytes });
  const columnsPage = (bytes = 13_000) => measured({ columnPartsGzipBytes: bytes });
  const optIn = (cellCopy = 12_694) =>
    measured({
      "block-export": 10_440,
      "cell-copy": cellCopy,
      "open-row": 3_776,
      "keep-on-top": 3_916,
      "column-groups": 5_323,
    });
  const editing = (over: Record<string, number> = {}) =>
    measured({
      editingCellsGzipBytes: 28_091,
      editingItemsGzipBytes: 18_140,
      editingRowsGzipBytes: 16_351,
      editingBothGzipBytes: 99_999, // reported only
      editingCellsMinBytes: 73_875,
      editingItemsMinBytes: 49_201,
      ...over,
    });
  const run = (values: Record<string, number>, react = 2_400, core = 130, pageBytes?: number) =>
    comparePerf(
      bundleBaseline,
      {
        "PF-BUNDLE": measured(values),
        "PF-BUNDLE-PAGE": page(pageBytes),
        "PF-BUNDLE-COLUMNS": columnsPage(),
        "PF-BUNDLE-OPT-IN": optIn(),
        "PF-BUNDLE-EDITING": editing(),
        "PF-BUNDLE-CANARY": measured({
          canaryReactGzipBytes: react,
          canaryCoreGzipBytes: core,
        }),
      },
      { maxRegression: 0.15, budgets: bundleBudgets },
    );

  it("passes at the baseline and within +2%", () => {
    expect(run({ bCoreOnlyGzipBytes: 44_000, aTypicalGzipBytes: 82_000 }).failures).toEqual([]);
    expect(run({ bCoreOnlyGzipBytes: 44_880, aTypicalGzipBytes: 83_640 }).failures).toEqual([]);
  });

  it("fails a product page over its ceiling", () => {
    const ok = { bCoreOnlyGzipBytes: 44_000, aTypicalGzipBytes: 82_000 };
    expect(run(ok, 2_400, 130, BUNDLE_CAPS.productPageGzipBytes).failures).toEqual([]);
    const { failures } = run(ok, 2_400, 130, BUNDLE_CAPS.productPageGzipBytes + SIZE_SLACK + 1);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("productPageGzipBytes");
  });

  it("only warns of a size that is over its limit by up to 1 KB, but not for the canaries", () => {
    const ok = { bCoreOnlyGzipBytes: 44_000, aTypicalGzipBytes: 82_000 };
    const { failures, warnings } = run(
      ok,
      2_400,
      130,
      BUNDLE_CAPS.productPageGzipBytes + SIZE_SLACK,
    );
    expect(failures).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("productPageGzipBytes")]);
    expect(run(ok, 3_585, 130).failures).toEqual([expect.stringContaining("canaryReactGzipBytes")]);
  });

  it("fails the page with the column parts over its own cap (council r8, Z3)", () => {
    const budgets = PERF_BUDGETS.filter(({ id }) => id === "PF-BUNDLE-COLUMNS");
    const check = (bytes: number) =>
      comparePerf(
        bundleBaseline,
        { "PF-BUNDLE-COLUMNS": columnsPage(bytes) },
        { maxRegression: 0.15, budgets },
      ).failures;
    expect(check(14_626)).toEqual([]);
    expect(check(14_627 + SIZE_SLACK)).toEqual([expect.stringContaining("columnPartsGzipBytes")]);
  });

  it("holds each part that a page may add to 3% over its recorded size (council r9, Y3)", () => {
    const budgets = PERF_BUDGETS.filter(({ id }) => id === "PF-BUNDLE-OPT-IN");
    const check = (bytes: number) =>
      comparePerf(
        bundleBaseline,
        { "PF-BUNDLE-OPT-IN": optIn(bytes) },
        { maxRegression: 0.15, budgets },
      ).failures;
    expect(check(13_074)).toEqual([]);
    expect(check(13_075 + SIZE_SLACK)).toEqual([expect.stringContaining("cell-copy")]);
  });

  it("holds cell editing and creating items to their ceilings, and their growth to 3% (council r10, Z3)", () => {
    const check = (over?: Record<string, number>) =>
      comparePerf(
        bundleBaseline,
        { "PF-BUNDLE-EDITING": editing(over) },
        { maxRegression: 0.15, budgets: [budgetById("PF-BUNDLE-EDITING")!] },
      ).failures;
    expect(check()).toEqual([]);
    for (const [key, limit] of Object.entries(budgetById("PF-BUNDLE-EDITING")!.limits)) {
      expect(check({ [key]: limit + SIZE_SLACK + 1 })).toEqual([expect.stringContaining(key)]);
    }
  });

  it("holds four parts of the page to 3% of their minified size, and their gzip size with room for its noise", () => {
    const { limits } = budgetById("PF-BUNDLE-PAGE")!;
    const part = (values: Record<string, number>) =>
      comparePerf(
        bundleBaseline,
        { "PF-BUNDLE-PAGE": measured({ productPageGzipBytes: 130_000, ...values }) },
        { maxRegression: 0.15, budgets: [budgetById("PF-BUNDLE-PAGE")!] },
      ).failures;
    const parts = ["search", "live-updates", "totals", "checkboxes"];
    const keys = parts.flatMap((name) => [name, `${name}-gzip`]);
    expect(Object.keys(limits).filter((key) => key !== "productPageGzipBytes")).toEqual(
      expect.arrayContaining(keys),
    );
    const atLimit = Object.fromEntries(keys.map((key) => [key, limits[key]!]));
    expect(part({ ...atLimit, "saved-views": 99_999, "saved-views-gzip": 99_999 })).toEqual([]);
    for (const key of keys) {
      expect(part({ [key]: limits[key]! + SIZE_SLACK + 1 })).toEqual([
        expect.stringContaining(key),
      ]);
    }
  });

  it("fails a PR that adds more than 2% over the baseline", () => {
    const result = run({ bCoreOnlyGzipBytes: 44_881 + SIZE_SLACK, aTypicalGzipBytes: 82_000 });
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("bCoreOnlyGzipBytes");
  });

  it("fails above the hard caps even when a baseline was edited upwards", () => {
    const high = snapshot({
      "PF-BUNDLE": measured({ bCoreOnlyGzipBytes: 70_000, aTypicalGzipBytes: 120_000 }),
    });
    const result = comparePerf(
      high,
      {
        "PF-BUNDLE": measured({
          bCoreOnlyGzipBytes: 61_441 + SIZE_SLACK,
          aTypicalGzipBytes: BUNDLE_CAPS.aTypicalGzipBytes + 1 + SIZE_SLACK,
        }),
        "PF-BUNDLE-PAGE": page(),
        "PF-BUNDLE-COLUMNS": columnsPage(),
        "PF-BUNDLE-OPT-IN": optIn(),
        "PF-BUNDLE-EDITING": editing(),
        "PF-BUNDLE-CANARY": measured({ canaryReactGzipBytes: 2_400, canaryCoreGzipBytes: 130 }),
      },
      { maxRegression: 0.15, budgets: bundleBudgets },
    );
    expect(result.failures).toHaveLength(2);
  });

  it("is held to the ceiling of the council, and to the ratchet and the caps as well", () => {
    const check = (ceiling: Record<string, number>, b: number, a: number) =>
      comparePerf(
        bundleBaseline,
        { "PF-BUNDLE": measured({ bCoreOnlyGzipBytes: b, aTypicalGzipBytes: a }) },
        {
          maxRegression: 0.15,
          budgets: budgetsInForce({ ceiling }).filter((budget) => budget.id === "PF-BUNDLE"),
        },
      ).failures;
    const { bCoreOnlyGzipBytes: b, aTypicalGzipBytes: a } = bundleBaseline.metrics["PF-BUNDLE"]!
      .values as Record<string, number>;
    const at = { bCoreOnlyGzipBytes: b!, aTypicalGzipBytes: a! };
    expect(check(at, b!, a!)).toEqual([]);
    expect(check(at, b! + 53 + SIZE_SLACK, a! + 53 + SIZE_SLACK)).toHaveLength(2);
    // A loose ceiling lifts neither the ratchet nor the caps.
    const loose = { bCoreOnlyGzipBytes: 70_000, aTypicalGzipBytes: 120_000 };
    expect(
      check(loose, Math.ceil(b! * 1.02) + SIZE_SLACK + 1, Math.ceil(a! * 1.02) + SIZE_SLACK + 1),
    ).toHaveLength(2);
    expect(check(loose, 61_441 + SIZE_SLACK, 112_641 + SIZE_SLACK).length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it("fails when the consumer bundle was not measured (the gate is never off)", () => {
    const result = comparePerf(bundleBaseline, {}, { maxRegression: 0.15, budgets: bundleBudgets });
    expect(result.failures).toContain("PF-BUNDLE: gating metric has no current data");
  });

  it("fails when unused React or core code leaks into a small import", () => {
    const ok = { bCoreOnlyGzipBytes: 44_000, aTypicalGzipBytes: 82_000 };
    expect(run(ok, 3_585).failures).toEqual([expect.stringContaining("canaryReactGzipBytes")]);
    expect(run(ok, 2_400, 513).failures).toEqual([expect.stringContaining("canaryCoreGzipBytes")]);
  });

  it("loads the committed v2 baseline", () => {
    const loaded = bundleBaselineMetrics(
      new URL("./bundle-baseline.json", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
    );
    expect(loaded["PF-BUNDLE"]?.status).toBe("measured");
    expect(loaded["PF-BUNDLE-CANARY"]?.status).toBe("measured");
  });
});

describe("the builds that the timing results name", () => {
  it("finds results of two builds in one directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmesh-builds-"));
    const write = (file: string, build: unknown) =>
      writeFileSync(join(dir, file), JSON.stringify({ build }));
    try {
      expect(buildsIn(dir)).toEqual([]);
      write("browser-bmesh.json", { name: "now", commit: "1111111" });
      write("scroll-trace.json", { name: "now", commit: "1111111" });
      expect(buildsIn(dir)).toEqual(["now, commit 1111111"]);
      write("scroll-trace.json", { name: "before", commit: "2222222" });
      expect(buildsIn(dir)).toHaveLength(2);
      write("scroll-trace.json", undefined);
      expect(buildsIn(dir)).toEqual(["now, commit 1111111", "a build without a name"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
