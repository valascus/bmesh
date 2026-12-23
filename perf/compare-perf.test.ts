import { describe, expect, it } from "vitest";
import { PERF_BUDGETS, budgetById, type PerfBudget } from "./budgets.ts";
import {
  budgetsInForce,
  bundleBaselineMetrics,
  comparePerf,
  formatTable,
  parseArgs,
} from "./compare-perf.ts";
import type { MetricEntry, PerfSnapshot } from "./metrics.ts";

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
        "PF-BUNDLE-CANARY",
        "PF-MOUNT",
        "PF-BURST",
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
      ].sort(),
    );
    for (const budget of PERF_BUDGETS) {
      // Gates turn on in their owning phase (§10.5(2)); later-phase metrics stay off.
      // The product page gates since P8-c landed (council r7, X3).
      if (budget.id === "PF-BUNDLE-PAGE") continue;
      // The columns page since P8-d landed (council r8, Z3).
      if (budget.id === "PF-BUNDLE-COLUMNS") continue;
      if (!["P0", "P1", "P2", "P3"].includes(budget.gatePhase)) {
        expect(budget.gating).toBe(false);
      }
    }
  });

  it("PF-BUNDLE gates (a) and (b) at the R-NFR-07 caps with the +2% ratchet, and both canaries gate", () => {
    const bundle = budgetById("PF-BUNDLE")!;
    expect(bundle.gating).toBe(true);
    expect(bundle.limits).toEqual({
      bCoreOnlyGzipBytes: 60 * 1024,
      aTypicalGzipBytes: 110 * 1024,
    });
    expect(bundle.relativeLimits).toEqual({ bCoreOnlyGzipBytes: 0.02, aTypicalGzipBytes: 0.02 });
    const canary = budgetById("PF-BUNDLE-CANARY")!;
    expect(canary.gating).toBe(true);
    expect(canary.limits).toEqual({
      canaryReactGzipBytes: 3.5 * 1024,
      canaryCoreGzipBytes: 0.5 * 1024,
    });
  });

  it("PF-MOUNT has a regression gate and no absolute limit until the lock rule runs", () => {
    const mount = budgetById("PF-MOUNT")!;
    expect(mount.gating).toBe(true);
    expect(mount.regressionKey).toBe("ms");
    expect(mount.limits).toEqual({});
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
      { "PF-GATE": measured({ p95: 8 }), "PF-SIZE": measured({ bytes: 1101 }) },
      options,
    );
    expect(result.failures.join("\n")).toContain("PF-SIZE: bytes 1101 exceeds baseline 1000 + 10%");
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

describe("parseArgs", () => {
  it("parses the documented CLI flags", () => {
    expect(
      parseArgs(["--baseline", "b.json", "--current", "res", "--max-regression", "0.2"]),
    ).toEqual({
      baseline: "b.json",
      bundleBaseline: "perf/bundle-baseline.json",
      current: "res",
      maxRegression: 0.2,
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
  const columnsPage = (bytes = 130_000) => measured({ productColumnsGzipBytes: bytes });
  const run = (values: Record<string, number>, react = 2_400, core = 130, pageBytes?: number) =>
    comparePerf(
      bundleBaseline,
      {
        "PF-BUNDLE": measured(values),
        "PF-BUNDLE-PAGE": page(pageBytes),
        "PF-BUNDLE-COLUMNS": columnsPage(),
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

  it("fails a product page over its cap of 117 KB (council r7, X3)", () => {
    const ok = { bCoreOnlyGzipBytes: 44_000, aTypicalGzipBytes: 82_000 };
    expect(run(ok, 2_400, 130, 117 * 1024).failures).toEqual([]);
    const { failures } = run(ok, 2_400, 130, 117 * 1024 + 1);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("productPageGzipBytes");
  });

  it("fails the page with the column parts over its own cap (council r8, Z3)", () => {
    const budgets = PERF_BUDGETS.filter(({ id }) => id === "PF-BUNDLE-COLUMNS");
    const check = (bytes: number) =>
      comparePerf(
        bundleBaseline,
        { "PF-BUNDLE-COLUMNS": columnsPage(bytes) },
        { maxRegression: 0.15, budgets },
      ).failures;
    expect(check(132_711)).toEqual([]);
    expect(check(132_712)).toEqual([expect.stringContaining("productColumnsGzipBytes")]);
  });

  it("fails a PR that adds more than 2% over the baseline", () => {
    const result = run({ bCoreOnlyGzipBytes: 44_881, aTypicalGzipBytes: 82_000 });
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
        "PF-BUNDLE": measured({ bCoreOnlyGzipBytes: 61_441, aTypicalGzipBytes: 112_641 }),
        "PF-BUNDLE-PAGE": page(),
        "PF-BUNDLE-COLUMNS": columnsPage(),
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
    expect(check(at, b! + 53, a! + 53)).toHaveLength(2);
    // A loose ceiling lifts neither the ratchet nor the caps.
    const loose = { bCoreOnlyGzipBytes: 70_000, aTypicalGzipBytes: 120_000 };
    expect(check(loose, Math.ceil(b! * 1.03), Math.ceil(a! * 1.03))).toHaveLength(2);
    expect(check(loose, 61_441, 112_641).length).toBeGreaterThanOrEqual(2);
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
