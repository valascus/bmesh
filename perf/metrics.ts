/**
 * Maps the existing perf harness outputs (written to a results directory) onto the master plan
 * §10.2 metric ids. The harness itself (perf/browser, packages/react/src/__perf__,
 * packages/core/bench, perf/bundle-size.ts) is not touched; this file only reads its JSON.
 *
 * Inputs (all optional, a missing file leaves its metrics `not-measured-yet`):
 *   core-bench.json      `bun run bench`
 *   commit-counts.json   `bun run test:perf:commits`
 *   browser-bmesh.json   `PERF_HOSTS=bmesh bun run test:perf:browser` (production React timing)
 *   browser-bmesh-commits.json  same command, profiling React pass (commit counts only)
 *   browser-finance-split.json    same command, §10.1 two-grid fixture (informational)
 *   browser-finance-split-grouped.json  same command, its grouped variant (PF-GROUP, PF-EXPANDALL)
 *   browser-editing.json        same command, keys and a paste (PF-TYPE, PF-PASTE)
 *   scroll-trace.json    `node perf/browser/scroll-trace.mjs --floors floor --gate perf/results/scroll-trace.json` (PF-SCROLL)
 *   scroll-trace-pinned.json  the same with `--dirs new=apps/examples/dist-perf?boxes`: a pinned column
 *                        `perf/quiet/run.mjs` writes the medians of its rounds under these names
 *   consumer-bundle.json `bun perf/consumer-bundle.ts --json perf/results/consumer-bundle.json` (PF-BUNDLE gate)
 *   bundle-gzip.json     `bun perf/check-bundle.ts` ({ coreGzipBytes, reactGzipBytes }), report only
 *   fetch-session.json   T-PF-10 churn session (`bunx playwright test --grep "@perf fetch"`)
 *   fetch-query.json     T-PF-10 same-frame filter + sort (same command)
 *   pf-jump.json         T-PF-07 jump + fling (`bunx playwright test --grep "@perf fetch policy"`)
 *   pf-mem.json          T-PF-11 cache-cap heap delta (same command)
 *   fetch-refresh.json   PF-FETCH-REFRESH refresh() revalidate (same command)
 *   pf-leak.json         T-LC-06 / T-PF-12 200 StrictMode cycles (`bunx playwright test --grep "@perf memory"`)
 */
import { existsSync, readFileSync } from "node:fs";
import { editingSizes, optInSizes, partSizes } from "./consumer-bundle.ts";
import { join } from "node:path";
import {
  GROUP_OVER_FLOOR_TARGET,
  GROUP_REFERENCE_BUILD,
  MOUNT_COMMIT_TARGET_MS,
  MOUNT_TARGET_MS,
  PERF_BUDGETS,
  type PerfPhase,
} from "./budgets.ts";

export interface MeasuredMetric {
  readonly status: "measured";
  readonly values: Readonly<Record<string, number>>;
  /** Which harness result(s) the numbers come from. */
  readonly source: string;
  readonly notes?: string;
  readonly flags?: readonly string[];
}

export interface NotMeasuredMetric {
  readonly status: "not-measured-yet";
  /** Phase that adds the measurement (the metric's gate phase). */
  readonly phase: PerfPhase;
  readonly reason?: string;
}

export type MetricEntry = MeasuredMetric | NotMeasuredMetric;

export interface PerfSnapshot {
  readonly schema: 1;
  readonly commit?: string;
  readonly runner?: string;
  readonly cpu?: string;
  readonly date?: string;
  readonly cpuThrottle?: number;
  readonly notes?: readonly string[];
  readonly metrics: Readonly<Record<string, MetricEntry>>;
}

type Json = Record<string, unknown>;

const readJson = (dir: string, name: string): Json | undefined => {
  const file = join(dir, name);
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8")) as Json;
};

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const round = (value: number, digits = 2): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** Drops `undefined` entries; returns undefined when nothing is left. */
const compact = (
  values: Record<string, number | undefined>,
): Record<string, number> | undefined => {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) out[key] = round(value);
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const asRecord = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;

interface BenchStat {
  readonly mean: number;
  readonly p99: number;
}

/** Reads vitest's raw bench JSON or the reduced `{ group: { name: { meanMs, p99Ms } } }` form. */
const readBench = (data: Json | undefined): Map<string, BenchStat> => {
  const out = new Map<string, BenchStat>();
  if (!data) return out;
  const files = data.testResults;
  if (Array.isArray(files)) {
    const results = (files as Json[]).flatMap((file) => (file.assertionResults ?? []) as Json[]);
    const benches = results.flatMap((result) => (result.benchmarks ?? []) as Json[]);
    for (const task of benches.flatMap((bench) => (bench.tasks ?? []) as Json[])) {
      const latency = asRecord(task.latency);
      const mean = num(latency?.mean);
      const p99 = num(latency?.p99);
      if (mean !== undefined && p99 !== undefined) out.set(String(task.name), { mean, p99 });
    }
    return out;
  }
  for (const group of Object.values(data)) {
    for (const [name, stat] of Object.entries(asRecord(group) ?? {})) {
      const mean = num(asRecord(stat)?.meanMs);
      const p99 = num(asRecord(stat)?.p99Ms);
      if (mean !== undefined && p99 !== undefined) out.set(name, { mean, p99 });
    }
  }
  return out;
};

/** Extracts every metric that the existing harness can produce from `dir`. */
/** Cells of the rows and columns a window of `perf-finance-split-grouped` shows after an expand. */
const EXPANDED_WINDOW_CELLS = 351;

export const extractMetrics = (dir: string): Record<string, MetricEntry> => {
  const bench = readBench(readJson(dir, "core-bench.json"));
  const counts = readJson(dir, "commit-counts.json");
  const browser = readJson(dir, "browser-bmesh.json");
  const browserCommits = readJson(dir, "browser-bmesh-commits.json");
  const commitScroll = asRecord(browserCommits?.scroll);
  const bundle = readJson(dir, "bundle-gzip.json");
  const consumerFile = join(dir, "consumer-bundle.json");
  const consumer = existsSync(consumerFile)
    ? (JSON.parse(readFileSync(consumerFile, "utf8")) as readonly {
        scenario: string;
        gzipBytes: number;
      }[])
    : undefined;
  const consumerGzip = (scenario: string): number | undefined =>
    num(consumer?.find((entry) => entry.scenario === scenario)?.gzipBytes);
  const over = (scenario: string, base: string): number | undefined => {
    const [whole, rest] = [consumerGzip(scenario), consumerGzip(base)];
    return whole === undefined || rest === undefined ? undefined : whole - rest;
  };
  const fetchSession = readJson(dir, "fetch-session.json");
  const grouped = readJson(dir, "browser-finance-split-grouped.json");
  const groupSample = (level: "groupsOfGroups" | "groupsOfRows", kind: string) =>
    asRecord(asRecord(asRecord(grouped?.group)?.[level])?.[kind]);
  const groupWork = (level: "groupsOfGroups" | "groupsOfRows", kind: string) =>
    num(groupSample(level, kind)?.workMs);
  const overFloor = (kind: "expand" | "collapse"): number | undefined => {
    // A quiet run has the median of the ratios of its rounds: each round over its own floor.
    const ofRounds = num(asRecord(asRecord(grouped?.group)?.overFloor)?.[kind]);
    if (ofRounds !== undefined) return ofRounds;
    const work = groupWork("groupsOfRows", kind);
    const floor = groupWork("groupsOfRows", "floor");
    return work === undefined || !floor ? undefined : Math.round((work / floor) * 100) / 100;
  };
  const expandedCells = num(groupSample("groupsOfRows", "expand")?.cells);
  const rowsExpand = groupWork("groupsOfRows", "expand");
  // Only the build that the council named is a reference; another one leaves the ratio unmeasured.
  const reference = asRecord(grouped?.reference);
  const referenceMs = String(reference?.commit).startsWith(GROUP_REFERENCE_BUILD)
    ? num(reference?.rowsExpandWorkMs)
    : undefined;
  const fetchQuery = readJson(dir, "fetch-query.json");
  const pfJump = readJson(dir, "pf-jump.json");
  const pfMem = readJson(dir, "pf-mem.json");
  const pfLeak = readJson(dir, "pf-leak.json");
  const fetchRefresh = readJson(dir, "fetch-refresh.json");

  const scroll = asRecord(browser?.scroll);
  const vertical = asRecord(scroll?.["vertical 1 row/frame"]);
  const horizontal = asRecord(scroll?.["horizontal 12 px/frame"]);
  const interactions = asRecord(browser?.interactions);
  const memory = asRecord(browser?.memory);
  const mounts = asRecord(browser?.mountMs);
  const count = (scenario: string, key: string): number | undefined => {
    const entry = asRecord(counts?.[scenario]);
    const value = num(entry?.[key]);
    return value !== undefined && value >= 0 ? value : undefined;
  };
  const median = (name: string): number | undefined =>
    num(asRecord(interactions?.[name])?.medianMs);
  const scripting = (name: string): number | undefined =>
    num(asRecord(interactions?.[name])?.scriptMs);

  const scrollTrace = readJson(dir, "scroll-trace.json");
  const scrollFloor = asRecord(scrollTrace?.overFloor);
  const pinnedFloor = asRecord(readJson(dir, "scroll-trace-pinned.json")?.overFloor);

  const measured: Record<string, MeasuredMetric> = {};
  const add = (
    id: string,
    values: Record<string, number | undefined>,
    source: string,
    extra: Pick<MeasuredMetric, "notes" | "flags"> = {},
  ): void => {
    const compacted = compact(values);
    if (compacted) measured[id] = { status: "measured", values: compacted, source, ...extra };
  };

  add(
    "PF-SCROLL",
    {
      p50: num(vertical?.p50),
      p95: num(vertical?.p95),
      p99: num(vertical?.p99),
      longTasks: num(vertical?.longTasks),
      p50OverFloor: num(scrollFloor?.p50),
      p95OverFloor: num(scrollFloor?.p95),
      p99OverFloor: num(scrollFloor?.p99),
      pinnedP50OverFloor: num(pinnedFloor?.p50),
      pinnedP95OverFloor: num(pinnedFloor?.p95),
      forcedLayouts: num(scrollTrace?.forcedLayouts),
      nodesPerRow: num(scrollTrace?.nodesPerRow),
      floorCpuMs: num(scrollTrace?.floorCpuMs),
    },
    "scroll-trace.json (against the floor) + browser-bmesh.json scroll[vertical 1 row/frame] (busy ms)",
    {
      notes:
        "100k flat synthetic rows, zero-latency adapter, 4x CPU throttle, not the finance fixture; p95 12 and p99 20 ms are targets for the reference machine, not gates (council budgets r7, X4)",
    },
  );
  add(
    "PF-COMMITS",
    {
      windowChangeCommits: count("vertical scroll: 1 row", "commits"),
      sameWindowCommits: count("vertical scroll: 5 px (same rows)", "commits"),
      browserCommitsPerFrame:
        num(asRecord(commitScroll?.["vertical 1 row/frame"])?.commitsPerFrame) ??
        num(vertical?.commitsPerFrame),
    },
    "commit-counts.json (happy-dom) + browser-bmesh-commits.json scroll[vertical 1 row/frame].commitsPerFrame (profiling React pass)",
  );
  {
    const entered = count("vertical scroll: 1 row", "rowRenders");
    const cells = count("vertical scroll: 1 row", "cellRenders");
    add(
      "PF-CELLS",
      {
        cellRendersPerEnteredRow:
          entered !== undefined && cells !== undefined && entered > 0 ? cells / entered : undefined,
        stayingRowRendersSameWindow: count("vertical scroll: 5 px (same rows)", "rowRenders"),
      },
      "commit-counts.json vertical scroll: 1 row (cellRenders / rowRenders) + 5 px (same rows)",
      {
        notes:
          "Default cells are host elements (0 renders); only app-renderer cells render. Asserted <= renderer columns in commit-budgets.test.tsx",
      },
    );
    add(
      "PF-OVERSCAN",
      { mountedRowsAfter1RowScroll: count("vertical scroll: 1 row", "mountedRows") },
      "commit-counts.json vertical scroll: 1 row mountedRows (happy-dom, 900 px / 32 px rows = 29 visible)",
      { notes: "Asserted <= visible + 20 + retained in commit-budgets.test.tsx" },
    );
    const dragCommits = count("drag-select: 5 frames x 3 pointermoves", "commits");
    add(
      "PF-DRAG",
      { commitsPerFrame: dragCommits !== undefined ? dragCommits / 5 : undefined },
      "commit-counts.json drag-select: 5 frames x 3 pointermoves (commits / 5)",
    );
  }
  add(
    "PF-HSCROLL",
    {
      p50: num(horizontal?.p50),
      p95: num(horizontal?.p95),
      p99: num(horizontal?.p99),
      longTasks: num(horizontal?.longTasks),
      rowRendersInSameColumnWindow: count("horizontal scroll: 40 px", "rowRenders"),
    },
    "browser-bmesh.json scroll[horizontal 12 px/frame] + commit-counts.json horizontal scroll",
  );
  const perGrid = num(memory?.domNodesPerGrid);
  add(
    "PF-DOM",
    { domNodes: perGrid ?? num(memory?.nodesLoaded), documentNodes: num(memory?.nodesLoaded) },
    perGrid !== undefined
      ? "browser-bmesh.json memory.domNodesPerGrid (elements under the grid root after scrolling 5,000 rows)"
      : "browser-bmesh.json memory.nodesLoaded",
    {
      notes:
        "domNodes is per grid (header + body + footer); documentNodes is Memory.getDOMCounters for the whole page",
    },
  );
  add(
    "PF-FOCUS",
    {
      cellRenders: count("focus move: ArrowDown", "cellRenders"),
      browserCommitsPerAction: num(
        asRecord(asRecord(browserCommits?.interactions)?.focusMove)?.commitsPerAction,
      ),
      commits: count("focus move: ArrowDown", "commits"),
      paintMedianMs: median("focusMove"),
      scriptingMs: scripting("focusMove"),
    },
    "commit-counts.json focus move + browser-bmesh.json interactions.focusMove",
    {
      notes:
        "scriptingMs is the page's script time per move (median of 20); paintMedianMs is dispatch to paint",
    },
  );
  add(
    "PF-SELECT",
    {
      paintMs: median("toggleRowSelection"),
      selectAllPaintMs: median("selectAll"),
      scriptingMs: scripting("toggleRowSelection"),
      selectAllScriptingMs: scripting("selectAll"),
      toggleCellRenders: count("selection toggle: ctrl+click row", "cellRenders"),
    },
    "browser-bmesh.json interactions.toggleRowSelection/selectAll + commit-counts.json selection toggle",
    {
      notes:
        "scriptingMs is the page's script time per toggle, the slower of select and clear (medians of 10)",
    },
  );
  const expandOverFloor = overFloor("expand");
  add(
    "PF-GROUP",
    {
      rowsExpandWorkMs: rowsExpand,
      rowsExpandOverReference:
        rowsExpand === undefined || !referenceMs ? undefined : rowsExpand / referenceMs,
      floorWorkMs: groupWork("groupsOfRows", "floor"),
      cells: expandedCells,
      groupsExpandWorkMs: groupWork("groupsOfGroups", "expand"),
      groupsCollapseWorkMs: groupWork("groupsOfGroups", "collapse"),
      rowsExpandOverFloor: expandOverFloor,
      rowsCollapseOverFloor: overFloor("collapse"),
      cellsLeftOut:
        expandedCells === undefined
          ? undefined
          : Math.max(0, EXPANDED_WINDOW_CELLS - expandedCells),
    },
    "browser-finance-split-grouped.json (T-PF-09: perf-finance-split-grouped, 3 levels)",
    {
      notes: "paint times are in the same file; the judged value is the median of 5 runs in turns",
      ...(expandOverFloor !== undefined && expandOverFloor > GROUP_OVER_FLOOR_TARGET
        ? { flags: [`rows-open-above-${GROUP_OVER_FLOOR_TARGET}x-floor-target`] }
        : {}),
    },
  );
  add(
    "PF-EXPANDALL",
    { maxInFlight: num(asRecord(grouped?.expandAll)?.maxInFlight) },
    "browser-finance-split-grouped.json expandAll (both grids, shared scheduler)",
  );
  const editing = readJson(dir, "browser-editing.json");
  const typed = (where: string, key: string): number | undefined =>
    num(asRecord(asRecord(editing?.type)?.[where])?.[key]);
  const [cellKeyMs, draftKeyMs] = [typed("cell", "scriptMs"), typed("draft", "scriptMs")];
  add(
    "PF-TYPE",
    {
      scriptingMs:
        cellKeyMs === undefined || draftKeyMs === undefined
          ? undefined
          : Math.max(cellKeyMs, draftKeyMs),
      cellMs: cellKeyMs,
      draftMs: draftKeyMs,
      cellCommits: typed("cell", "commits"),
      draftCommits: typed("draft", "commits"),
    },
    "browser-editing.json type (production React, 4x CPU throttle)",
    { notes: "script time per key, the slower of a cell editor and a draft field (medians of 40)" },
  );
  const paste = asRecord(editing?.paste);
  add(
    "PF-PASTE",
    {
      commits: num(paste?.commits),
      scriptingMs: num(paste?.scriptMs),
      commitsToPaint: num(paste?.commitsToPaint),
      paintMs: num(paste?.paintMs),
      unthrottledMs: num(asRecord(paste?.unthrottled)?.scriptMs),
    },
    "browser-editing.json paste (500 rows x 10 columns into one new draft, production React, 4x CPU throttle)",
    {
      notes: "from the event until the page is at rest, so later commits count too (medians of 5)",
    },
  );
  const patchStream = asRecord(browser?.patchStream);
  const patchScript = (view: string, key: string): number | undefined =>
    num(asRecord(asRecord(patchStream?.[view])?.script)?.[key]);
  add(
    "PF-PATCH",
    {
      flushMsPerFrame: patchScript("flat", "p95"),
      reactRenders: num(asRecord(asRecord(browserCommits?.patchStream)?.flat)?.commits),
      flushP50Ms: patchScript("flat", "p50"),
      flushCpuP95Ms: patchScript("flat", "cpuP95"),
      patchesPerSecond: num(asRecord(patchStream?.flat)?.perSecond),
      deferredApplyP95Ms: patchScript("deferredApply", "p95"),
      groupedP95Ms: patchScript("grouped", "p95"),
      burstToPaintMs: num(browser?.patchMsPerBurst),
    },
    "browser-bmesh.json patchStream (T-PF-06: 1,000 cell patches a second on visible rows for 4 s, all script of the page per frame, 4x CPU throttle) + browser-bmesh-commits.json patchStream (commits)",
    {
      notes:
        "flushMsPerFrame is the p95. The page sends the patches too, and that is in it. burstToPaintMs is 1,000 patches in one frame up to the paint, which this metric was before 2026-12-23. In a grouped view every push reads the groups again, and the page's own adapter answers in the same thread",
    },
  );
  // `packages/core/bench/core.bench.ts` "live patches": 5,000 cell patches through the real
  // LiveController (patch queue + coalescing + cache application) and one scheduler tick, i.e. the
  // "coalesced in one frame" of PF-BURST. The O(1)-per-enqueue half is asserted by T-BN-03 in
  // `packages/core/src/live/live-controller.test.ts` (5k vs 50k enqueues scale linearly).
  const burst = bench.get("5,000 cell patches (visible rows) + flush");
  add(
    "PF-BURST",
    { mean: burst?.mean, p99: burst?.p99 },
    "core-bench.json live patches: 5,000 cell patches (visible rows) + flush",
  );
  add(
    "PF-SELECTALL-1M",
    { ms: bench.get("selectAll + count + toFilter (1M rows)")?.p99 },
    "core-bench.json T-BN-02: selectAll + count + toFilter (1M rows), p99",
  );
  const mountMs = num(mounts?.["flat 100k"]);
  const mountCommit = num(
    asRecord(asRecord(browser?.mountDetail)?.["flat 100k"])?.toFirstRowsCommitMs,
  );
  const production = browser?.reactBuild === "production";
  const mountFlags = [
    ...(mountMs !== undefined && mountMs > MOUNT_TARGET_MS
      ? [`above-${MOUNT_TARGET_MS}ms-target`]
      : []),
    ...(mountCommit !== undefined && mountCommit > MOUNT_COMMIT_TARGET_MS
      ? [`first-rows-commit-above-${MOUNT_COMMIT_TARGET_MS}ms-target`]
      : []),
  ];
  add(
    "PF-MOUNT",
    { ms: mountMs, toFirstRowsCommitMs: mountCommit },
    production
      ? "browser-bmesh.json mountMs[flat 100k]: performance.measure from useGridApi construction to the paint after the first data-row commit (per grid, visible rows, production React, median of 5, 4x throttle, 1440x900)"
      : "browser-bmesh.json mountMs[flat 100k] (root.render to first data rows, profiling React, median of 5, 4x throttle)",
    mountFlags.length > 0
      ? {
          flags: mountFlags,
          notes:
            "The targets are reported. The limits of 100 and 60 ms bind with --quiet (council budgets r8, Z2); the 15% regression against the baseline always does.",
        }
      : {},
  );
  // T-PF-11 (apps/examples/tests/perf/fetch-policy.perf.spec.ts) on the finance-split fixture when
  // present; otherwise the older browser-bmesh.json approximation.
  if (pfMem) {
    add(
      "PF-MEM",
      { heapDeltaMB: num(pfMem.heapDeltaMB), leakedListeners: num(pfMem.leakedListeners) },
      "pf-mem.json (T-PF-11: finance-split, both block caches driven past 100 blocks x 50 rows x 30 cols, forced GC; listeners compared at the same scroll position)",
    );
  } else {
    const listenersBefore = num(memory?.listenersBefore);
    const listenersAfter = num(memory?.listenersAfterUnmount);
    add(
      "PF-MEM",
      {
        heapDeltaMB: num(memory?.heapDeltaMB),
        leakedListeners:
          listenersBefore !== undefined && listenersAfter !== undefined
            ? listenersAfter - listenersBefore
            : undefined,
        heapAfterUnmountDeltaMB: num(memory?.heapAfterUnmountDeltaMB),
      },
      "browser-bmesh.json memory (100k rows after scrolling ~5,000 rows, forced GC)",
      { notes: "Approximation: not the 100-block x 50 x 30 cache-cap scenario of T-PF-11" },
    );
  }
  add(
    "PF-JUMP",
    {
      networkRequestsPerGrid: num(pfJump?.networkRequestsPerGrid),
      abortedPerGrid: num(pfJump?.abortedPerGrid),
      realRowsAfterGestureMs: num(pfJump?.realRowsAfterGestureMs),
    },
    "pf-jump.json (T-PF-07: finance-split, 0 -> 90% jump + 24-frame fling; worst of the two grids)",
  );
  add(
    "PF-FETCH-REFRESH",
    { requests: num(fetchRefresh?.requests) },
    "fetch-refresh.json (refresh() revalidate on finance-split after warming the cache; flat equivalent of 30 expanded groups until P4)",
  );
  add(
    "PF-LEAK",
    {
      heapDeltaMB: num(pfLeak?.heapDeltaMB),
      leakedListeners: num(pfLeak?.leakedListeners),
      liveTimers: num(pfLeak?.liveTimers),
    },
    "pf-leak.json (T-LC-06 = T-PF-12: 200 StrictMode mount/unmount cycles after 300 warm-up, forced GC)",
  );
  // T-PF-10 (apps/examples/tests/perf/fetch-determinism.perf.spec.ts) on the perf-finance-split
  // fixture. Counts are the worst of the two grids; they are deterministic, so they gate exactly.
  add(
    "PF-FETCH-0",
    {
      rowGroupRequests: num(fetchSession?.rowGroupRequests),
      auxRequests: num(fetchSession?.auxRequests),
    },
    "fetch-session.json (T-PF-10 churn session, row/group requests; aux listed separately)",
  );
  add(
    "PF-FETCH-DUP",
    {
      duplicateFetches: num(fetchSession?.duplicateFetches),
      refetchAfterEviction: num(fetchSession?.refetchAfterEviction),
    },
    "fetch-session.json (duplicate-fetch dev warnings over the session; refetchAfterEviction reported, not gated)",
  );
  add(
    "PF-FETCH-QUERY",
    {
      queryChangedRequests: num(fetchQuery?.queryChangedRequests),
      queryChangedRequestsMin: num(fetchQuery?.queryChangedRequestsMin),
    },
    "fetch-query.json (T-PF-10 one filter + one sort in the same frame; max and min over the two grids)",
  );
  add(
    "PF-BUNDLE",
    {
      bCoreOnlyGzipBytes: consumerGzip("b-core-only"),
      aTypicalGzipBytes: consumerGzip("a-typical"),
    },
    "consumer-bundle.json (perf/consumer-bundle.ts: minified, tree-shaken, production, React external, gzip 9)",
    {
      notes: `report only, not gating: whole-dist core ${String(num(bundle?.coreGzipBytes))} B, react ${String(num(bundle?.reactGzipBytes))} B (perf/check-bundle.ts)`,
    },
  );
  add(
    "PF-BUNDLE-PAGE",
    {
      productPageGzipBytes: consumerGzip("p-product-page"),
      ...partSizes(consumer ?? [], "minBytes"),
      ...Object.fromEntries(
        Object.entries(partSizes(consumer ?? [])).map(([part, bytes]) => [`${part}-gzip`, bytes]),
      ),
    },
    "consumer-bundle.json (scenario p-product-page, and what it loses without each part)",
  );
  add(
    "PF-BUNDLE-COLUMNS",
    {
      columnPartsGzipBytes: over("s-product-columns", "p-product-page"),
      productColumnsGzipBytes: consumerGzip("s-product-columns"),
    },
    "consumer-bundle.json (scenario s-product-columns, less p-product-page)",
  );
  add(
    "PF-BUNDLE-OPT-IN",
    {
      ...optInSizes(consumer ?? [], "minBytes"),
      everythingGzipBytes: consumerGzip("u-everything"),
    },
    "consumer-bundle.json (scenarios o-*, less p-product-page; u-everything)",
  );
  const [editingGzip, editingMin] = (["gzipBytes", "minBytes"] as const).map((of) =>
    editingSizes(consumer ?? [], of),
  );
  add(
    "PF-BUNDLE-EDITING",
    {
      editingCellsGzipBytes: editingGzip?.["u-editing-cells"],
      editingItemsGzipBytes: editingGzip?.["u-editing-items"],
      editingRowsGzipBytes: editingGzip?.["u-editing-rows"],
      editingBothGzipBytes: editingGzip?.["u-editing-both"],
      editingCellsMinBytes: editingMin?.["u-editing-cells"],
      editingItemsMinBytes: editingMin?.["u-editing-items"],
    },
    "consumer-bundle.json (scenarios u-editing-*, less a-typical)",
  );
  add(
    "PF-BUNDLE-CANARY",
    {
      canaryReactGzipBytes: consumerGzip("e-canary-react"),
      canaryCoreGzipBytes: consumerGzip("f-canary-core"),
    },
    "consumer-bundle.json e-canary-react (`useGridApi`, core external) and f-canary-core (`GridConfigError`)",
  );

  const metrics: Record<string, MetricEntry> = {};
  for (const budget of PERF_BUDGETS) {
    metrics[budget.id] = measured[budget.id] ?? {
      status: "not-measured-yet",
      phase: budget.gatePhase,
    };
  }
  return metrics;
};
