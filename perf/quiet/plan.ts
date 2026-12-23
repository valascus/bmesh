/** The parts of the quiet run (run.mjs) that need no browser: what it does in which order, and its numbers. */
import { GROUP_REFERENCE_BUILD, PERF_BUDGETS, type PerfBudget } from "../budgets.ts";
import { comparePerf, type Comparison } from "../compare-perf.ts";
import { medianOf, mergeRuns } from "../median.ts";
import type { MetricEntry } from "../metrics.ts";

/** Above this load (percent of all cores) before a run, its number is suspect. */
export const QUIET_LOAD = 15;

export interface Build {
  readonly name: string;
  readonly commit: string;
}

export interface Step {
  readonly id: string;
  readonly kind: "build" | "commits" | "grid" | "group" | "editing" | "scroll" | "pinned";
  /** `undefined` for the two scroll steps: all builds take turns inside them. */
  readonly build?: Build;
  readonly round: number;
}

/** `name=commit` or a commit alone, which is then its own name. */
export const parseBuild = (text: string): { readonly name: string; readonly ref: string } => {
  const at = text.indexOf("=");
  const [name, ref] = at < 0 ? [text, text] : [text.slice(0, at), text.slice(at + 1)];
  if (!/^[\w.-]+$/.test(name) || ref === "" || ref.startsWith("-")) {
    throw new Error(
      `a build is name=commit, with letters, digits, "." and "-" in the name: ${text}`,
    );
  }
  return { name, ref };
};

/** Every build once per round; even rounds go backwards, so that no build is always the first. */
export const inTurns = <T>(items: readonly T[], round: number): readonly T[] =>
  round % 2 === 1 ? items : [...items].reverse();

export const planSteps = (
  builds: readonly Build[],
  rounds: { readonly grid: number; readonly group: number; readonly scroll: number },
  hasPinnedPage = false,
  /** Builds from before the page of PF-TYPE and PF-PASTE have none to measure. */
  hasEditingPage: (build: Build) => boolean = () => false,
): readonly Step[] => {
  const steps: Step[] = builds.flatMap((build) => [
    { id: `build ${build.name}`, kind: "build", build, round: 0 } as const,
  ]);
  for (const build of builds) {
    steps.push({ id: `commits ${build.name}`, kind: "commits", build, round: 0 });
  }
  for (let round = 1; round <= Math.max(rounds.grid, rounds.group, rounds.scroll); round += 1) {
    for (const build of inTurns(builds, round)) {
      for (const kind of ["grid", "group"] as const) {
        if (round <= rounds[kind])
          steps.push({ id: `${kind} ${round} ${build.name}`, kind, build, round });
      }
      if (round <= rounds.grid && hasEditingPage(build)) {
        steps.push({ id: `editing ${round} ${build.name}`, kind: "editing", build, round });
      }
    }
    if (round <= rounds.scroll) {
      steps.push({ id: `scroll ${round}`, kind: "scroll", round });
      if (hasPinnedPage) steps.push({ id: `pinned ${round}`, kind: "pinned", round });
    }
  }
  return steps;
};

/**
 * Cores that take over 1.5 times the median core for the same work. Efficiency cores that are a little
 * slower stay in: leaving out half of a computer would change what is measured.
 */
export const slowCores = (msPerCore: readonly number[]): readonly number[] => {
  const limit = medianOf(msPerCore) * 1.5;
  return msPerCore.flatMap((ms, core) => (ms > limit ? [core] : []));
};

type Json = Record<string, unknown>;
const at = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((node, key) => (node as Json | undefined)?.[key], value);

/** The files of one round of one build, by the names that metrics.ts reads. */
export interface RoundFiles {
  "browser-bmesh.json"?: Json;
  "browser-finance-split-grouped.json"?: Json;
  "browser-editing.json"?: Json;
  "scroll-trace.json"?: Json;
  /** The page with a pinned column, over a floor of its own (council v2-budgets r8, Z4). */
  "scroll-trace-pinned.json"?: Json;
}
export const ROUND_FILES = [
  "browser-bmesh.json",
  "browser-finance-split-grouped.json",
  "browser-editing.json",
  "scroll-trace.json",
  "scroll-trace-pinned.json",
] as const satisfies readonly (keyof RoundFiles)[];

/** Whether the scroll page of a commit has the pinned column: an older one would ignore the query. */
export const PINNED_PAGE = "boxes";
export const hasPinnedPage = (hostSource: string): boolean =>
  hostSource.includes(`has("${PINNED_PAGE}")`);

const groupWork = (files: RoundFiles, kind: string): number | undefined =>
  at(files["browser-finance-split-grouped.json"], "group", "groupsOfRows", kind, "workMs") as
    | number
    | undefined;

/**
 * Names the build in each file, and adds what one file cannot know: the rows of a group over the floor of
 * this round, and the same of the reference build in this round.
 */
export const stamp = (
  files: RoundFiles,
  build: Build,
  reference: { readonly build: Build; readonly files: RoundFiles } | undefined,
): RoundFiles => {
  const out: RoundFiles = {};
  for (const [name, data] of Object.entries(files) as [keyof RoundFiles, Json][]) {
    out[name] = { ...data, build };
  }
  const grouped = out["browser-finance-split-grouped.json"];
  if (grouped === undefined) return out;
  const floor = groupWork(files, "floor");
  const over = (kind: string) => {
    const work = groupWork(files, kind);
    return work === undefined || !floor ? undefined : work / floor;
  };
  grouped.group = {
    ...(grouped.group as Json),
    overFloor: { expand: over("expand"), collapse: over("collapse") },
  };
  const referenceMs = reference && groupWork(reference.files, "expand");
  if (reference && referenceMs !== undefined) {
    grouped.reference = { ...reference.build, rowsExpandWorkMs: referenceMs };
  }
  return out;
};

/** The medians of the rounds, under the same names; of a count with the limit 0 the largest. */
export const mergeRounds = (rounds: readonly RoundFiles[]): RoundFiles => {
  const out: RoundFiles = {};
  for (const name of ROUND_FILES) {
    const runs = rounds.flatMap((round) => round[name] ?? []);
    if (runs.length > 0) out[name] = { ...(mergeRuns(runs) as Json), rounds: runs.length };
  }
  // The gate of X4 is the quotient of the medians, not the median of the quotients.
  for (const scroll of [out["scroll-trace.json"], out["scroll-trace-pinned.json"]]) {
    if (scroll === undefined) continue;
    const [grid, floor] = [scroll.grid, scroll.floor] as Record<string, number>[];
    scroll.overFloor = Object.fromEntries(
      Object.entries(grid!).map(([key, value]) => [key, value / floor![key]!]),
    );
  }
  return out;
};

export const isReference = (build: Build): boolean =>
  build.commit.startsWith(GROUP_REFERENCE_BUILD);

export const QUIET_BUDGETS: readonly PerfBudget[] = PERF_BUDGETS.filter(
  (budget) => budget.quietGate,
);

type Metrics = Readonly<Record<string, MetricEntry>>;
export interface BuildMetrics {
  readonly build: Build;
  /** Of the medians, the way compare-perf.ts reads them. */
  readonly metrics: Metrics;
  readonly rounds: readonly Metrics[];
}

const NO_BASELINE = { schema: 1, metrics: {} } as const;

/** The limits of the quiet budgets alone. The baseline and the other gates are for compare-perf.ts. */
export const judge = (metrics: Metrics): Comparison =>
  comparePerf(NO_BASELINE, metrics, { maxRegression: 0, budgets: QUIET_BUDGETS, quiet: true });

const valueOf = (metrics: Metrics, id: string, key: string): number | undefined => {
  const entry = metrics[id];
  return entry?.status === "measured" ? entry.values[key] : undefined;
};
const show = (value: number): string => String(Math.round(value * 100) / 100);

/** One line per value, one column per build: the median, the lowest and the highest round. */
export const formatResults = (results: readonly BuildMetrics[], judged: string): string => {
  const header = [
    "value",
    "limit",
    ...results.map(
      ({ build }) =>
        `${build.name} ${build.commit.slice(0, 7)}${build.name === judged ? " (judged)" : ""}`,
    ),
    "judged",
  ];
  const lines = [header];
  for (const budget of QUIET_BUDGETS) {
    for (const key of [...Object.keys(budget.limits), ...(budget.reported ?? [])]) {
      const limit = budget.limits[key];
      let verdict = "";
      const cells = results.map(({ build, metrics, rounds }) => {
        const median = valueOf(metrics, budget.id, key);
        if (build.name === judged && limit !== undefined) {
          verdict = median === undefined ? "NO NUMBER" : median > limit ? "MISSED" : "met";
        }
        if (median === undefined) return "-";
        const values = rounds.flatMap((round) => valueOf(round, budget.id, key) ?? []);
        if (values.length === 0) return show(median);
        const range = `${show(Math.min(...values))}-${show(Math.max(...values))}`;
        return `${show(median)} (${range}${values.length < rounds.length ? `, ${values.length} runs` : ""})`;
      });
      lines.push([
        `${budget.id} ${key}`,
        limit === undefined ? "-" : show(limit),
        ...cells,
        verdict,
      ]);
    }
  }
  const widths = header.map((_, column) => Math.max(...lines.map((line) => line[column]!.length)));
  const rule = widths.map((width) => "-".repeat(width));
  return [lines[0]!, rule, ...lines.slice(1)]
    .map((line) =>
      line
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
};
