import { describe, expect, it } from "vitest";
import { PERF_BUDGETS, type PerfBudget } from "./budgets.ts";
import { comparePerf, formatTable, parseArgs } from "./compare-perf.ts";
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
  it("has unique ids and gates PF-BUNDLE (P0) plus the P2 metrics that are green", () => {
    const ids = PERF_BUDGETS.map((budget) => budget.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(PERF_BUDGETS.filter((budget) => budget.gating).map((budget) => budget.id)).toEqual([
      "PF-COMMITS",
      "PF-CELLS",
      "PF-OVERSCAN",
      "PF-DOM",
      "PF-DRAG",
      "PF-BUNDLE",
    ]);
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

describe("parseArgs", () => {
  it("parses the documented CLI flags", () => {
    expect(
      parseArgs(["--baseline", "b.json", "--current", "res", "--max-regression", "0.2"]),
    ).toEqual({ baseline: "b.json", current: "res", maxRegression: 0.2 });
  });

  it("rejects a bad --max-regression", () => {
    expect(() => parseArgs(["--max-regression", "abc"])).toThrow();
  });
});
