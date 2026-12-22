/**
 * Perf contract gate (master plan §10.3 / §10.5).
 *
 *   bun perf/compare-perf.ts --baseline perf/baseline.json --current perf/results --max-regression 0.15
 *
 * For every §10.2 budget it checks the current results (extracted from the harness outputs in the
 * `--current` directory) against (1) the absolute limits and the exact counts, (2) the relative limits
 * vs the baseline and (3) the regression of the metric's p95 (or other `regressionKey`) vs the baseline. A failure
 * of a `gating` budget exits 1; non-gating budgets only warn. Prints a table.
 */
import { existsSync, readFileSync } from "node:fs";
import { PERF_BUDGETS, type PerfBudget } from "./budgets.ts";
import { extractMetrics, type MetricEntry, type PerfSnapshot } from "./metrics.ts";

/**
 * PF-BUNDLE's baseline is `perf/bundle-baseline.json` (v2, consumer-bundle measurement), not
 * `baseline.json`: it moves only in a phase-landing PR (R-NFR-07 ratchet). Returns the entries that
 * replace `baseline.metrics["PF-BUNDLE"]` and `["PF-BUNDLE-CANARY"]`.
 */
export const bundleBaselineMetrics = (file: string): Record<string, MetricEntry> => {
  if (!existsSync(file)) return {};
  const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  if (data.schema !== 2) {
    throw new Error(
      `${file}: expected schema 2 (consumer-bundle measurement), got ${String(data.schema)}`,
    );
  }
  const bytes = (key: string): number => {
    const value = data[key];
    if (typeof value !== "number") throw new Error(`${file}: ${key} is missing`);
    return value;
  };
  const source = `${file} @ ${String(data.commit)}`;
  return {
    "PF-BUNDLE": {
      status: "measured",
      values: {
        bCoreOnlyGzipBytes: bytes("bCoreOnlyGzipBytes"),
        aTypicalGzipBytes: bytes("aTypicalGzipBytes"),
      },
      source,
    },
    "PF-BUNDLE-CANARY": {
      status: "measured",
      values: {
        canaryReactGzipBytes: bytes("canaryReactGzipBytes"),
        canaryCoreGzipBytes: bytes("canaryCoreGzipBytes"),
      },
      source,
    },
  };
};

export type RowStatus = "ok" | "BREACH" | "REGRESSION" | "warn" | "no-data" | "not-measured";

export interface ComparisonRow {
  readonly id: string;
  readonly gating: boolean;
  readonly status: RowStatus;
  /** Human-readable problems (breaches and regressions). */
  readonly problems: readonly string[];
  readonly current: string;
  readonly budget: string;
  readonly baseline: string;
  /** Regression of `regressionKey` vs baseline, as a ratio (0.1 = +10%), when computable. */
  readonly delta: number | undefined;
}

export interface Comparison {
  readonly rows: readonly ComparisonRow[];
  /** Problems of gating budgets. Non-empty means exit code 1. */
  readonly failures: readonly string[];
  /** Problems of non-gating budgets, plus gating metrics with no current data. */
  readonly warnings: readonly string[];
}

export interface CompareOptions {
  readonly maxRegression: number;
  readonly budgets?: readonly PerfBudget[];
}

const fmt = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);

const summarise = (budget: PerfBudget, entry: MetricEntry | undefined): string => {
  if (!entry || entry.status !== "measured") return "-";
  const keys = [
    ...new Set([
      ...(budget.regressionKey ? [budget.regressionKey] : []),
      ...Object.keys(budget.limits),
      ...Object.keys(budget.exact ?? {}),
      ...Object.keys(budget.relativeLimits ?? {}),
    ]),
  ];
  const shown = keys.filter((key) => entry.values[key] !== undefined);
  const list = shown.length > 0 ? shown : Object.keys(entry.values).slice(0, 3);
  return list.map((key) => `${key}=${fmt(entry.values[key]!)}`).join(" ");
};

const budgetText = (budget: PerfBudget): string => {
  const parts = [
    ...Object.entries(budget.limits)
      .filter(([key]) => budget.exact?.[key] === undefined)
      .map(([key, limit]) => `${key}<=${fmt(limit)}`),
    ...Object.entries(budget.exact ?? {}).map(([key, expected]) => `${key}==${fmt(expected)}`),
    ...Object.entries(budget.relativeLimits ?? {}).map(
      ([key, rel]) => `${key}<=base+${fmt(rel * 100)}%`,
    ),
  ];
  return parts.length > 0 ? parts.join(" ") : "(no numeric limit)";
};

export const comparePerf = (
  baseline: PerfSnapshot,
  current: Readonly<Record<string, MetricEntry>>,
  options: CompareOptions,
): Comparison => {
  const rows: ComparisonRow[] = [];
  const failures: string[] = [];
  const warnings: string[] = [];

  for (const budget of options.budgets ?? PERF_BUDGETS) {
    const cur = current[budget.id];
    const base = baseline.metrics[budget.id];
    const baseMeasured = base?.status === "measured" ? base : undefined;
    const common = {
      id: budget.id,
      gating: budget.gating,
      budget: budgetText(budget),
      baseline: summarise(budget, baseMeasured),
    };

    if (!cur || cur.status !== "measured") {
      if (budget.gating) {
        const message = `${budget.id}: gating metric has no current data`;
        failures.push(message);
        rows.push({
          ...common,
          status: "no-data",
          problems: [message],
          current: "-",
          delta: undefined,
        });
      } else {
        rows.push({
          ...common,
          status: "not-measured",
          problems: [],
          current: "-",
          delta: undefined,
        });
      }
      continue;
    }

    const problems: string[] = [];
    let kind: "BREACH" | "REGRESSION" | undefined;

    for (const [key, limit] of Object.entries(budget.limits)) {
      if (budget.exact?.[key] !== undefined) continue; // reported by the exact check below
      const value = cur.values[key];
      if (value !== undefined && value > limit) {
        problems.push(`${budget.id}: ${key} ${fmt(value)} exceeds budget ${fmt(limit)}`);
        kind = "BREACH";
      }
    }
    for (const [key, expected] of Object.entries(budget.exact ?? {})) {
      const value = cur.values[key];
      if (value === undefined) {
        problems.push(`${budget.id}: ${key} was not measured (expected exactly ${fmt(expected)})`);
        kind = "BREACH";
      } else if (value !== expected) {
        problems.push(`${budget.id}: ${key} ${fmt(value)} is not exactly ${fmt(expected)}`);
        kind = "BREACH";
      }
    }
    for (const [key, rel] of Object.entries(budget.relativeLimits ?? {})) {
      const value = cur.values[key];
      const reference = baseMeasured?.values[key];
      if (value !== undefined && reference !== undefined && value > reference * (1 + rel)) {
        problems.push(
          `${budget.id}: ${key} ${fmt(value)} exceeds baseline ${fmt(reference)} + ${fmt(rel * 100)}%`,
        );
        kind = "BREACH";
      }
    }

    let delta: number | undefined;
    if (budget.regressionKey) {
      const value = cur.values[budget.regressionKey];
      const reference = baseMeasured?.values[budget.regressionKey];
      if (value !== undefined && reference !== undefined) {
        if (reference > 0) {
          delta = value / reference - 1;
        } else if (value > 0) {
          delta = Number.POSITIVE_INFINITY;
        } else {
          delta = 0;
        }
        if (delta > options.maxRegression) {
          const shown = Number.isFinite(delta) ? `+${fmt(delta * 100)}%` : "from 0";
          problems.push(
            `${budget.id}: ${budget.regressionKey} regressed ${shown} vs baseline (${fmt(reference)} -> ${fmt(value)}), limit +${fmt(options.maxRegression * 100)}%`,
          );
          kind ??= "REGRESSION";
        }
      }
    }

    for (const flag of cur.flags ?? []) warnings.push(`${budget.id}: flagged ${flag}`);
    if (budget.gating) failures.push(...problems);
    else warnings.push(...problems);

    rows.push({
      ...common,
      status: kind === undefined ? "ok" : budget.gating ? kind : "warn",
      problems,
      current: summarise(budget, cur),
      delta,
    });
  }
  return { rows, failures, warnings };
};

const pad = (text: string, width: number): string => text.padEnd(width);

export const formatTable = (comparison: Comparison): string => {
  const header = ["Metric", "Gate", "Status", "Current", "Budget", "Baseline", "Delta"];
  const body = comparison.rows.map((row) => [
    row.id,
    row.gating ? "gating" : "info",
    row.status,
    row.current,
    row.budget,
    row.baseline,
    row.delta === undefined || !Number.isFinite(row.delta)
      ? "-"
      : `${row.delta >= 0 ? "+" : ""}${fmt(row.delta * 100)}%`,
  ]);
  const widths = header.map((title, index) =>
    Math.max(title.length, ...body.map((cells) => cells[index]!.length)),
  );
  const line = (cells: readonly string[]) =>
    cells.map((cell, index) => pad(cell, widths[index]!)).join("  ");
  return [line(header), line(widths.map((width) => "-".repeat(width))), ...body.map(line)].join(
    "\n",
  );
};

interface CliArgs {
  baseline: string;
  bundleBaseline: string;
  current: string;
  maxRegression: number;
}

export const parseArgs = (argv: readonly string[]): CliArgs => {
  const args: CliArgs = {
    baseline: "perf/baseline.json",
    bundleBaseline: "perf/bundle-baseline.json",
    current: "perf/results",
    maxRegression: 0.15,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--baseline" && value) args.baseline = value;
    else if (flag === "--bundle-baseline" && value) args.bundleBaseline = value;
    else if (flag === "--current" && value) args.current = value;
    else if (flag === "--max-regression" && value) {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`--max-regression must be a non-negative number, got "${value}"`);
      }
      args.maxRegression = parsed;
    } else continue;
    i += 1;
  }
  return args;
};

interface BundleAllowances {
  readonly p4ExitTargets: Readonly<Record<string, number>>;
  readonly interim?: { readonly heldTo: "p4ExitTargets" };
}

/**
 * The budgets in force. Between the landing of child rows and P4 exit, PF-BUNDLE is held to the P4-exit
 * targets instead of the +2% ratchet (council v2-budgets r4, Q2). The caps always apply.
 */
export const budgetsInForce = (allowances: BundleAllowances): readonly PerfBudget[] =>
  PERF_BUDGETS.map((budget) => {
    if (budget.id !== "PF-BUNDLE" || allowances.interim === undefined) return budget;
    const { relativeLimits: _ratchet, ...rest } = budget;
    const limits = Object.fromEntries(
      Object.entries(budget.limits).map(([key, cap]) => {
        const target = allowances.p4ExitTargets[key];
        // The targets are "less than".
        return [key, target === undefined ? cap : Math.min(cap, target - 1)];
      }),
    );
    return { ...rest, limits };
  });

export const runCli = (argv: readonly string[]): number => {
  const args = parseArgs(argv);
  const recorded = JSON.parse(readFileSync(args.baseline, "utf8")) as PerfSnapshot;
  const baseline: PerfSnapshot = {
    ...recorded,
    metrics: { ...recorded.metrics, ...bundleBaselineMetrics(args.bundleBaseline) },
  };
  const current = extractMetrics(args.current);
  const allowances = JSON.parse(
    readFileSync("perf/bundle-allowances.json", "utf8"),
  ) as BundleAllowances;
  const comparison = comparePerf(baseline, current, {
    maxRegression: args.maxRegression,
    budgets: budgetsInForce(allowances),
  });
  process.stdout.write(`${formatTable(comparison)}\n\n`);
  for (const warning of comparison.warnings) process.stdout.write(`WARN  ${warning}\n`);
  for (const failure of comparison.failures) process.stderr.write(`FAIL  ${failure}\n`);
  const gating = comparison.rows.filter((row) => row.gating).length;
  process.stdout.write(
    `\n${comparison.failures.length === 0 ? "PASS" : "FAIL"}: ${gating} gating metric(s), ${comparison.warnings.length} warning(s), max regression ${args.maxRegression * 100}%\n`,
  );
  return comparison.failures.length === 0 ? 0 : 1;
};

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
