/**
 * Perf contract gate (master plan §10.3 / §10.5).
 *
 *   bun perf/compare-perf.ts --baseline perf/baseline.json --current perf/results --max-regression 0.15 [--quiet]
 *
 * For every §10.2 budget it checks the current results (extracted from the harness outputs in the
 * `--current` directory) against (1) the absolute limits and the exact counts, (2) the relative limits
 * vs the baseline and (3) the regression of the metric's p95 (or other `regressionKey`) vs the baseline. A failure
 * of a `gating` budget exits 1; non-gating budgets only warn. Prints a table.
 *
 * `--quiet` is for the results of a quiet computer (`perf/quiet/run.mjs`): the limits of the budgets with
 * `quietGate` bind, and one without a number fails. Without it those limits only warn.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PERF_BUDGETS, slackOf, type PerfBudget } from "./budgets.ts";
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
  /** Something of this budget can fail the run: its limits, or its regression check alone. */
  readonly gating: boolean;
  readonly gate: "gating" | "regression" | "quiet only" | "info";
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
  /** The results are of a quiet computer: the limits of `quietGate` budgets bind. */
  readonly quiet?: boolean;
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
      ...(budget.reported ?? []),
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
    const quiet = options.quiet === true && budget.quietGate === true;
    const limitsBind = quiet || (budget.gating && !budget.quietGate);
    const gating = quiet || budget.gating;
    const common = {
      id: budget.id,
      gating,
      gate: limitsBind
        ? ("gating" as const)
        : gating
          ? ("regression" as const)
          : budget.quietGate
            ? ("quiet only" as const)
            : ("info" as const),
      budget: budgetText(budget),
      baseline: summarise(budget, baseMeasured),
    };

    if (!cur || cur.status !== "measured") {
      if (gating) {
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
    /** Of these, the sizes that are over by less than what fails a build. */
    const within: string[] = [];
    const slack = slackOf(budget);
    let kind: "BREACH" | "REGRESSION" | undefined;

    for (const [key, limit] of Object.entries(budget.limits)) {
      if (budget.exact?.[key] !== undefined) continue; // reported by the exact check below
      const value = cur.values[key];
      if (value === undefined && quiet) {
        problems.push(`${budget.id}: ${key} was not measured (limit ${fmt(limit)})`);
        kind = "BREACH";
      }
      if (value !== undefined && value > limit) {
        const problem = `${budget.id}: ${key} ${fmt(value)} exceeds budget ${fmt(limit)}`;
        if (value > limit + slack) kind = "BREACH";
        else within.push(problem);
        problems.push(problem);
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
        const problem = `${budget.id}: ${key} ${fmt(value)} exceeds baseline ${fmt(reference)} + ${fmt(rel * 100)}%`;
        if (value > reference * (1 + rel) + slack) kind = "BREACH";
        else within.push(problem);
        problems.push(problem);
      }
    }

    // What binds of the problems so far, then the regression, which has its own switch.
    const binding = limitsBind ? problems.filter((problem) => !within.includes(problem)) : [];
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
          const problem = `${budget.id}: ${budget.regressionKey} regressed ${shown} vs baseline (${fmt(reference)} -> ${fmt(value)}), limit +${fmt(options.maxRegression * 100)}%`;
          problems.push(problem);
          if (gating) binding.push(problem);
          if (kind === undefined || !limitsBind) kind = "REGRESSION";
        }
      }
    }

    for (const flag of cur.flags ?? []) warnings.push(`${budget.id}: flagged ${flag}`);
    failures.push(...binding);
    warnings.push(...problems.filter((problem) => !binding.includes(problem)));

    rows.push({
      ...common,
      status: kind === undefined ? "ok" : binding.length > 0 ? kind : "warn",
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
    row.gate,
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
  quiet: boolean;
}

export const parseArgs = (argv: readonly string[]): CliArgs => {
  const args: CliArgs = {
    baseline: "perf/baseline.json",
    bundleBaseline: "perf/bundle-baseline.json",
    current: "perf/results",
    maxRegression: 0.15,
    quiet: argv.includes("--quiet"),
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
  /** Measured size plus the unspent allowances of the phases, in tenths of a KB (council r5, V6). */
  readonly ceiling: Readonly<Record<string, number>>;
}

/** Half of the tenth of a KB that the council counts in. */
const CEILING_ROUNDING = 52;

/** The budgets in force: PF-BUNDLE never passes the ceiling of the council, nor the ratchet. */
export const budgetsInForce = (allowances: BundleAllowances): readonly PerfBudget[] =>
  PERF_BUDGETS.map((budget) => {
    if (budget.id !== "PF-BUNDLE") return budget;
    const limits = Object.fromEntries(
      Object.entries(budget.limits).map(([key, cap]) => {
        const ceiling = allowances.ceiling[key];
        return [key, ceiling === undefined ? cap : Math.min(cap, ceiling + CEILING_ROUNDING)];
      }),
    );
    return { ...budget, limits };
  });

/** The files of a quiet run. `perf/quiet/run.mjs` writes into each which build it is of. */
const QUIET_FILES = [
  "browser-bmesh.json",
  "browser-finance-split-grouped.json",
  "browser-editing.json",
  "scroll-trace.json",
  "scroll-trace-pinned.json",
] as const;

/** The builds that the timing results in `dir` name: one, unless files of two runs were mixed. */
export const buildsIn = (dir: string): readonly string[] => {
  const builds = QUIET_FILES.flatMap((name) => {
    const file = join(dir, name);
    if (!existsSync(file)) return [];
    const { build } = JSON.parse(readFileSync(file, "utf8")) as {
      build?: string | { readonly name: string; readonly commit: string };
    };
    if (build === undefined) return ["a build without a name"];
    return [typeof build === "string" ? build : `${build.name}, commit ${build.commit}`];
  });
  return [...new Set(builds)];
};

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
    quiet: args.quiet,
  });
  const builds = buildsIn(args.current);
  const failures = [...comparison.failures];
  if (args.quiet) {
    process.stdout.write(`timing results of: ${builds.join("; ") || "no build"}\n\n`);
    if (builds.length > 1) failures.push(`the timing results are of ${builds.length} builds`);
  }
  process.stdout.write(`${formatTable(comparison)}\n\n`);
  for (const warning of comparison.warnings) process.stdout.write(`WARN  ${warning}\n`);
  for (const failure of failures) process.stderr.write(`FAIL  ${failure}\n`);
  const gating = comparison.rows.filter((row) => row.gating).length;
  process.stdout.write(
    `\n${failures.length === 0 ? "PASS" : "FAIL"}: ${gating} gating metric(s), ${comparison.warnings.length} warning(s), max regression ${args.maxRegression * 100}%\n`,
  );
  return failures.length === 0 ? 0 : 1;
};

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
