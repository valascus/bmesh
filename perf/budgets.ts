/**
 * Master plan §10.2 as data: the single source for CI (`compare-perf.ts`) and docs.
 *
 * - `limits` are absolute upper bounds on named values of the metric (`values` in baseline/current
 *   results). A value above its limit is a budget breach.
 * - `relativeLimits` are allowed growth ratios against the committed baseline (PF-BUNDLE, R-NFR-07).
 * - `regressionKey` is the value compared against the baseline with `--max-regression` (the p95 for
 *   timing metrics). `null` means the metric is only checked against its absolute limits.
 * - `exact` pins deterministic counts (§10.4: "fetch counts ... are exact and fail on any breach"):
 *   a measured value that differs from the pinned one in either direction is a breach, so "exactly
 *   1 request" cannot be met by 0. A pinned key with no measured value is also a breach.
 * - `gating` is false until the phase named by `gatePhase` flips it, by editing this file in that
 *   phase's PR (§10.5(2)): PF-FETCH-0/DUP/QUERY and PF-BURST from P1.
 * - `quietGate` marks the timing budgets, whose limits mean something only on a quiet computer (council
 *   budgets r6 W5, r8). `compare-perf.ts --quiet` makes them binding, and then a limit without a
 *   number fails. Without the flag they are reported. `perf/quiet/run.mjs` makes the numbers.
 * - PF-BUNDLE is the consumer bundle of `perf/consumer-bundle.ts` (R-NFR-07 as amended 2026-12-21,
 *   council budgets r2): hard caps and a +2% ratchet against `perf/bundle-baseline.json`. It gates
 *   (a) and (b) from the PR that switched the measurement and must never be turned off; the two
 *   tree-shaking canaries are PF-BUNDLE-CANARY (council budgets r3). Editing a cap here to pass a build is never acceptable: an
 *   overrun reopens the council. The per-phase allowances are `perf/bundle-allowances.json`.
 */

export type PerfPhase = "P0" | "P1" | "P2" | "P3" | "P4" | "P5" | "P8" | "P12";

export interface PerfBudget {
  /** Metric id, e.g. `PF-SCROLL`. */
  readonly id: string;
  readonly metric: string;
  /** The §10.2 budget, verbatim in spirit; the numbers live in `limits`. */
  readonly budget: string;
  readonly unit: "ms" | "count" | "MB" | "bytes" | "mixed";
  /** Upper bounds on named result values. */
  readonly limits: Readonly<Record<string, number>>;
  /** Values shown next to the limits and never judged. */
  readonly reported?: readonly string[];
  /** Allowed growth ratio vs. the baseline, per named value (0.15 = +15%). */
  readonly relativeLimits?: Readonly<Record<string, number>>;
  /** Deterministic counts that must equal the pinned value exactly (no tolerance, no direction). */
  readonly exact?: Readonly<Record<string, number>>;
  /** Value compared to the baseline for the regression check; `null` = absolute limits only. */
  readonly regressionKey: string | null;
  /** Test IDs (master plan §11) that measure this metric. */
  readonly measuredBy: readonly string[];
  /** Phase in which the metric becomes a gate (§10.5(2)). */
  readonly gatePhase: PerfPhase;
  /** Whether a breach or regression fails CI today. With `quietGate` that is the regression alone. */
  readonly gating: boolean;
  /** The limits bind with `compare-perf.ts --quiet` only, and then each of them needs a number. */
  readonly quietGate?: true;
}

/** Reported targets without a gate: PF-MOUNT (D-31, r8 Z2) and PF-GROUP (r8 Z1). */
export const MOUNT_TARGET_MS = 60;
export const MOUNT_COMMIT_TARGET_MS = 45;
export const GROUP_OVER_FLOOR_TARGET = 2;

/**
 * The build that the opening of a group with rows is compared with, in turns in the same session
 * (council budgets r8, Z1). It moves only to a build that is faster.
 */
export const GROUP_REFERENCE_BUILD = "32b6733";

/** R-NFR-07 caps in bytes (KiB x 1024), as measured by `perf/consumer-bundle.ts`. */
export const BUNDLE_CAPS = {
  /** (b) core-only: `createGrid` + `InMemoryAdapter`. */
  bCoreOnlyGzipBytes: 60 * 1024,
  /**
   * (a) typical: core + `<BMesh>` / `useGridApi`. The size on 2026-12-28: the owner took it with the fixes of
   * `docs/plans/api-plan.md`, as those of (b), of the product page and of cell editing; and once more on that day
   * with the faults that a user can see (ADR-0028).
   */
  aTypicalGzipBytes: 117_722,
  /**
   * A product page with every part that the council named (`p-product-page`; r5 V1, r8 Z3;
   * final since r9, Y3; raised by the owner on 2026-12-28).
   */
  productPageGzipBytes: 144_879,
  /**
   * Every part of P8-d (`s-product-columns`), over the product page of the same tree: measured 14,200 plus 3%
   * (council r9, Y3).
   */
  columnPartsGzipBytes: 14_626,
  /** Cell editing over the typical grid of the same tree (`u-editing-cells`; the owner, 2026-12-28). */
  editingCellsGzipBytes: 28_091,
  /** Creating items over the same grid (`u-editing-items`; council r10, Z3, provisional). */
  editingItemsGzipBytes: 18_140,
  /** Canary: a `useGridApi`-only import with `@bmesh/core` external. */
  canaryReactGzipBytes: 3.5 * 1024,
  /** Canary: a `GridConfigError`-only import from `@bmesh/core`. */
  canaryCoreGzipBytes: 0.5 * 1024,
} as const;

/**
 * A size over its limit is a warning, and fails the build only beyond this many bytes over it (the owner,
 * 2026-12-24). The limits stood within a few bytes of the code, and gzip moves by more than that with nothing
 * changed. Not for the canaries, which are small and catch what every import would drag in.
 */
export const SIZE_SLACK = 1024;
export const slackOf = ({ id, unit }: Pick<PerfBudget, "id" | "unit">): number =>
  unit === "bytes" && id !== "PF-BUNDLE-CANARY" ? SIZE_SLACK : 0;

/** What a part may grow to: its recorded size plus 3%. */
const plus3 = (bytes: number): number => Math.floor(bytes * 1.03);

/**
 * The gzip size of a part is the difference of two pages, and moves by up to 180 B with nothing changed in
 * the part. Its old ceiling and that much more only catches what compresses badly; then the council decides.
 */
const GZIP_NOISE = 180;

/** Any PR may add at most this over `perf/bundle-baseline.json` unless it is a phase-landing PR. */
export const BUNDLE_RATCHET = 0.02;

export const PERF_BUDGETS: readonly PerfBudget[] = [
  {
    id: "PF-SCROLL",
    metric: "Vertical scroll frame over cached rows",
    // Council budgets r7, X4: against the floor, because the browser alone needs an estimated 11 to
    // 14 ms at p95 for these rows. p95 12 and p99 20 ms are reported as targets for the reference machine.
    budget:
      "CPU time per frame at p50 and p95 <= 1.75x the floor of the same session, 0 forced layouts, 0 long tasks > 50 ms, at most 38 nodes per row",
    unit: "mixed",
    limits: {
      p50OverFloor: 1.75,
      p95OverFloor: 1.75,
      forcedLayouts: 0,
      longTasks: 0,
      nodesPerRow: 38,
    },
    // The page with a pinned column, over a floor with the same (council r8, Z4). From the release on
    // both are limits of 1.75.
    reported: ["pinnedP50OverFloor", "pinnedP95OverFloor"],
    regressionKey: "p99OverFloor",
    measuredBy: ["T-PF-01"],
    gatePhase: "P2",
    gating: false,
    quietGate: true, // council r6, W5
  },
  {
    id: "PF-COMMITS",
    metric: "React commits per scroll frame",
    budget: "<= 1 when the row window changes; 0 when it does not",
    unit: "count",
    limits: { windowChangeCommits: 1, sameWindowCommits: 0, browserCommitsPerFrame: 1 },
    regressionKey: null,
    measuredBy: ["T-PF-02", "T-RN-01", "T-RN-02"],
    gatePhase: "P2",
    gating: true, // P2 exit: green at 4x, production React (docs/benchmarks/p2-perf.md)
  },
  {
    id: "PF-CELLS",
    metric: "Cell renders per newly entered row",
    budget: "<= visible columns; 0 for rows that stay",
    unit: "count",
    limits: { cellRendersPerEnteredRow: 2, stayingRowRendersSameWindow: 0 },
    regressionKey: null,
    measuredBy: ["T-RN-01"],
    gatePhase: "P2",
    gating: true, // P2 exit: green at 4x, production React (docs/benchmarks/p2-perf.md)
  },
  {
    id: "PF-HSCROLL",
    metric: "Horizontal scroll frame",
    budget: "p95 <= 10 ms; 0 row/cell renders while the column window is unchanged",
    unit: "ms",
    limits: { p95: 10 },
    regressionKey: "p95",
    measuredBy: ["T-PF-03", "T-RN-04"],
    gatePhase: "P2",
    gating: false,
    quietGate: true,
  },
  {
    id: "PF-OVERSCAN",
    metric: "Overscan / mounted rows per grid",
    budget:
      "10 rows each side; mounted <= visible + 20 + retained (focused row + rows with an open editor)",
    unit: "count",
    limits: { mountedRowsAfter1RowScroll: 50 },
    regressionKey: null,
    measuredBy: ["T-RN-01"],
    gatePhase: "P2",
    gating: true, // P2 exit: green at 4x, production React (docs/benchmarks/p2-perf.md)
  },
  {
    id: "PF-DOM",
    metric: "DOM nodes per grid (body + header + footer)",
    budget: "<= 2,500 (excluding the Draft Band and keep-on-top band)",
    unit: "count",
    limits: { domNodes: 2500 },
    regressionKey: "domNodes",
    measuredBy: ["T-PF-01"],
    gatePhase: "P2",
    gating: true, // P2 exit: green at 4x, production React (docs/benchmarks/p2-perf.md)
  },
  {
    id: "PF-FOCUS",
    metric: "Focus move (arrow key)",
    budget: "<= 3 ms scripting; <= 2 cells re-rendered",
    unit: "mixed",
    limits: { scriptingMs: 3, cellRenders: 2 },
    regressionKey: null,
    measuredBy: ["T-PF-04", "T-RN-05"],
    gatePhase: "P2",
    gating: false,
    quietGate: true,
  },
  {
    id: "PF-SELECT",
    metric: "Selection toggle (row, group, select-all)",
    // Council budgets r8: the times to paint are information. A frame at 60 Hz alone takes 16.7 ms.
    budget:
      "<= 4 ms scripting; re-renders <= affected visible rows + subscribed chrome; select-all O(1); times to paint reported",
    unit: "ms",
    limits: { scriptingMs: 4, selectAllScriptingMs: 4 },
    reported: ["paintMs", "selectAllPaintMs"],
    regressionKey: null,
    measuredBy: ["T-PF-05"],
    gatePhase: "P2",
    gating: false,
    quietGate: true,
  },
  {
    id: "PF-SELECTALL-1M",
    metric: "Sel.selectAll + count + toFilter at 1M rows",
    budget: "<= 16 ms, O(1) memory",
    unit: "ms",
    limits: { ms: 16 },
    // The bench measures under 0.01 ms: +15% of that is noise, as in PF-BURST.
    regressionKey: null,
    measuredBy: ["T-BN-02"],
    gatePhase: "P5",
    gating: true,
  },
  {
    id: "PF-DRAG",
    metric: "Drag-select / drag-range",
    budget: "<= 1 commit per frame",
    unit: "count",
    limits: { commitsPerFrame: 1 },
    regressionKey: null,
    measuredBy: ["T-RN-02"],
    gatePhase: "P2",
    gating: true, // P2 exit: green at 4x, production React (docs/benchmarks/p2-perf.md)
  },
  {
    id: "PF-GROUP",
    metric: "Group expand and collapse with cached children: script + style + layout",
    budget:
      "children are groups: <= 16 ms; children are data rows: open <= 60 ms at 4x throttle and <= 1.15x the reference build of the same session, close <= 2x the browser's floor for the same cells, same run; no cell of the visible window left out (council r4 and r8; median of 5 runs in turns)",
    unit: "mixed",
    limits: {
      groupsExpandWorkMs: 16,
      groupsCollapseWorkMs: 16,
      rowsExpandWorkMs: 60,
      rowsExpandOverReference: 1.15,
      rowsCollapseOverFloor: 2,
      cellsLeftOut: 0,
    },
    reported: ["rowsExpandOverFloor", "floorWorkMs", "cells"],
    regressionKey: null,
    measuredBy: ["T-PF-09"],
    gatePhase: "P4",
    gating: false,
    quietGate: true,
  },
  {
    id: "PF-EXPANDALL",
    metric: "Expand-all (grouped variant, both grids)",
    budget:
      "O(1) state change; requests only for nodes in window + overscan; <= 5 in flight across both grids",
    unit: "count",
    limits: { maxInFlight: 5 },
    regressionKey: null,
    // Also in every run of the browser tests: apps/examples/tests/perf-finance-split.spec.ts.
    measuredBy: ["T-PF-09"],
    gatePhase: "P4",
    gating: true, // a count, so the computer does not matter
  },
  {
    id: "PF-JUMP",
    metric: "Scrollbar jump 0 -> 90% / fling",
    budget:
      "<= 6 requests reach the network per grid; off-window ones aborted; real rows <= latency + 1 frame after settle",
    unit: "count",
    limits: { networkRequestsPerGrid: 6 },
    regressionKey: null,
    measuredBy: ["T-PF-07"],
    gatePhase: "P3",
    gating: true, // P3 exit: green (4/4 requests, finance-split, 2026-12-22)
  },
  {
    id: "PF-PATCH",
    metric: "Cell patches on visible rows",
    budget: "1,000/s sustained, flush <= 4 ms/frame, 0 React renders for default text cells",
    unit: "ms",
    // The p95 of the frames of a stream, at 4x throttle like the other timing budgets.
    limits: { flushMsPerFrame: 4, reactRenders: 0 },
    reported: [
      "flushP50Ms",
      "flushCpuP95Ms",
      "patchesPerSecond",
      "deferredApplyP95Ms",
      "groupedP95Ms",
      "burstToPaintMs",
    ],
    regressionKey: "flushMsPerFrame",
    measuredBy: ["T-PF-06"],
    gatePhase: "P8",
    gating: false,
    quietGate: true, // the renders are also counted in every run of the unit tests (T-PF-06)
  },
  {
    id: "PF-BURST",
    metric: "5,000 cell patches in one frame",
    budget: "coalesced in <= 16 ms, O(1) per enqueue",
    unit: "ms",
    limits: { p99: 16 },
    // Absolute budget only. The bench measures ~1 ms against a 16 ms budget; a +15% p99 check
    // against a baseline from another machine is noise at that scale (observed +35% between two
    // runs of identical code). The O(1)-per-enqueue half is T-BN-03 (live-controller.test.ts).
    regressionKey: null,
    measuredBy: ["T-BN-03"],
    gatePhase: "P1",
    gating: true,
  },
  {
    id: "PF-MOUNT",
    metric: "Mount to first rows, excluding network",
    budget:
      "<= 100 ms to the paint (target 60), <= 60 ms to the first-rows commit (target 45); provisional, down only; without --quiet the regression gate alone",
    unit: "ms",
    // Set by council budgets r8 (Z2): the median was 89, and the lock rule gives no number above 87.
    // When the median of a reference runner is above 87 the council meets again. The targets are reported.
    limits: { ms: 100, toFirstRowsCommitMs: 60 },
    // The regression gate is against `perf/baseline.json` PF-MOUNT, re-measured at HEAD at 1440x900
    // on production React (176.1 ms, laptop, provisional; re-applied to the first CI median).
    regressionKey: "ms",
    measuredBy: ["T-PF-01"],
    gatePhase: "P2",
    gating: true,
    quietGate: true,
  },
  {
    id: "PF-MEM",
    metric: "Heap delta per grid at the cache cap (100 blocks x 50 rows x 30 cols)",
    budget: "<= 40 MB; 0 leaked listeners after destroy",
    unit: "MB",
    limits: { heapDeltaMB: 40, leakedListeners: 0 },
    regressionKey: "heapDeltaMB",
    measuredBy: ["T-PF-11"],
    gatePhase: "P3",
    gating: true, // P3 exit: green (2.6-4.5 MB/grid, 0 listeners left at the same position)
  },
  {
    id: "PF-LEAK",
    metric: "200 StrictMode mount/unmount cycles",
    budget: "heap delta < 1 MB; 0 listeners/timers",
    unit: "MB",
    limits: { heapDeltaMB: 1, leakedListeners: 0 },
    regressionKey: null,
    measuredBy: ["T-PF-12", "T-LC-06"],
    gatePhase: "P3",
    gating: true, // P3 exit: green via T-LC-06 (apps/examples/tests/perf/memory.perf.spec.ts)
  },
  {
    id: "PF-MAXROWS",
    metric: "Scaled scroll",
    budget: "2,000,000 rows at 32 px in Chromium and Firefox; bottom row exact",
    unit: "count",
    // No number to compare: T-PF-08 in apps/examples/tests/perf/render-gates.perf.spec.ts passes or fails, in
    // both browsers, with the browser tests of ci.yml.
    limits: {},
    regressionKey: null,
    measuredBy: ["T-PF-08"],
    gatePhase: "P2",
    gating: false,
  },
  {
    id: "PF-FETCH-0",
    metric: "Fetch determinism (churn session)",
    budget:
      "0 row/group adapter requests for parent re-render x100, identity churn x100, density x10, column ops x20, selection x100, locale x2",
    unit: "count",
    limits: { rowGroupRequests: 0 },
    exact: { rowGroupRequests: 0 },
    regressionKey: null,
    measuredBy: ["T-PF-10", "T-FD-01", "T-FD-02", "T-FD-03", "T-FD-04", "T-FD-05"],
    gatePhase: "P1",
    gating: true,
  },
  {
    id: "PF-FETCH-DUP",
    metric: "Duplicate fetches during the scripted session",
    budget: "0",
    unit: "count",
    limits: { duplicateFetches: 0 },
    exact: { duplicateFetches: 0 },
    regressionKey: null,
    measuredBy: ["T-PF-10"],
    gatePhase: "P1",
    gating: true,
  },
  {
    id: "PF-FETCH-QUERY",
    metric: "One filter change + one sort change in the same frame",
    budget: "exactly 1 query-changed request per grid",
    unit: "count",
    limits: { queryChangedRequests: 1 },
    exact: { queryChangedRequests: 1, queryChangedRequestsMin: 1 },
    regressionKey: null,
    measuredBy: ["T-PF-10", "T-FD-09"],
    gatePhase: "P1",
    gating: true,
  },
  {
    id: "PF-FETCH-REFRESH",
    metric: "refresh() with 30 expanded groups, 8 visible",
    budget: "requests = visible scopes' blocks only (<= 10)",
    unit: "count",
    limits: { requests: 10 },
    regressionKey: null,
    measuredBy: ["T-BC-13"],
    gatePhase: "P3",
    gating: true, // P3 exit: green (2/2 browser, <= 10 in T-BC-13)
  },
  {
    id: "PF-TYPE",
    metric: "Editor keystroke",
    budget: "<= 2 ms scripting; only the editor re-renders",
    unit: "ms",
    limits: { scriptingMs: 2 },
    reported: ["cellMs", "draftMs", "cellCommits", "draftCommits"],
    regressionKey: "scriptingMs",
    // What renders is counted in every run of the unit tests (T-ED-04 and "PF-TYPE" in draft-band.test.tsx).
    measuredBy: ["T-ED-04"],
    gatePhase: "P12",
    gating: false,
    quietGate: true,
  },
  {
    id: "PF-PASTE",
    metric: "Paste 500 rows x 10 columns into drafts",
    budget: "one commit; <= 50 ms scripting",
    unit: "ms",
    limits: { commits: 1, scriptingMs: 50 },
    reported: ["commitsToPaint", "paintMs", "unthrottledMs"],
    regressionKey: "scriptingMs",
    measuredBy: ["T-CR-05"],
    gatePhase: "P12",
    gating: false,
    quietGate: true,
  },
  {
    id: "PF-BUNDLE",
    metric: "Consumer-bundle gzip sizes per R-NFR-07 (perf/consumer-bundle.ts)",
    budget:
      "(b) core-only <= 59,962 B; (a) typical <= 117,722 B (the owner, 2026-12-28); each PR <= baseline + 2% (phase-landing PRs within their allowance)",
    unit: "bytes",
    limits: {
      bCoreOnlyGzipBytes: BUNDLE_CAPS.bCoreOnlyGzipBytes,
      aTypicalGzipBytes: BUNDLE_CAPS.aTypicalGzipBytes,
    },
    // Ratchet against perf/bundle-baseline.json (v2), which `compare-perf.ts` loads for this metric.
    relativeLimits: {
      bCoreOnlyGzipBytes: BUNDLE_RATCHET,
      aTypicalGzipBytes: BUNDLE_RATCHET,
    },
    regressionKey: null,
    measuredBy: ["T-BN-07"],
    gatePhase: "P0",
    gating: true, // never off: (a) and (b) gate from the PR that switched the measurement
  },
  {
    id: "PF-BUNDLE-PAGE",
    metric: "Gzip size of a product page: core and react with all parts a product uses",
    budget:
      "<= 144,879 B (the owner, 2026-12-28); search, live updates, totals and the checkbox column grow by at most 3% of their minified size (council of 2026-12-23), and their gzip size stays within 180 B of the ceiling before it",
    unit: "bytes",
    limits: {
      productPageGzipBytes: BUNDLE_CAPS.productPageGzipBytes,
      search: plus3(9_510),
      "live-updates": plus3(18_763),
      totals: plus3(11_620),
      checkboxes: plus3(7_870),
      "search-gzip": 3_796 + GZIP_NOISE,
      "live-updates-gzip": 7_383 + GZIP_NOISE,
      "totals-gzip": 4_640 + GZIP_NOISE,
      "checkboxes-gzip": 2_953 + GZIP_NOISE,
    },
    reported: ["saved-views", "child-rows", "saved-views-gzip", "child-rows-gzip"],
    regressionKey: null,
    measuredBy: ["T-BN-07"],
    gatePhase: "P8",
    gating: true,
  },
  {
    id: "PF-BUNDLE-COLUMNS",
    metric: "Gzip size of the product page plus column menu, chooser and toolbar with their models",
    budget:
      "<= 14,626 B over the product page of the same tree (council r9, Y3); the whole page is reported",
    unit: "bytes",
    limits: { columnPartsGzipBytes: BUNDLE_CAPS.columnPartsGzipBytes },
    reported: ["productColumnsGzipBytes"],
    regressionKey: null,
    measuredBy: ["T-BN-07"],
    gatePhase: "P8",
    gating: true,
  },
  {
    id: "PF-BUNDLE-OPT-IN",
    metric: "Minified size of each part that a page may add, over the product page",
    budget:
      "each at most 3% over its recorded size (council r9, Y3); the page with everything is reported, and the owner is told",
    unit: "bytes",
    // Minified and not gzip: the gzip of a small part moves by 60 to 180 B with the rest of the page, which is
    // more than 3% of it. Recorded on 2026-12-23: 10,440, 12,694, 3,776 and 3,916 B; gzip 4.1, 5.1, 1.3 and 1.4 KB.
    limits: {
      "block-export": 10_753,
      "cell-copy": 13_074,
      "open-row": 3_889,
      "keep-on-top": 4_033,
      "column-groups": plus3(4_760), // recorded at its landing, 2026-12-28
    },
    reported: ["everythingGzipBytes"],
    regressionKey: null,
    measuredBy: ["T-BN-07"],
    gatePhase: "P8",
    gating: true,
  },
  {
    id: "PF-BUNDLE-EDITING",
    metric: "Size of cell editing and of creating items, each over the typical grid",
    budget:
      "<= 28,091 B (the owner, 2026-12-28) and <= 18,140 B gzip (council r10, Z3, provisional), and minified at most 73,875 and 49,201 B; both together are reported",
    unit: "bytes",
    // Minified for the growth, as in PF-BUNDLE-OPT-IN. Recorded on 2026-12-23: 69,160 and 47,768 B.
    limits: {
      editingCellsGzipBytes: BUNDLE_CAPS.editingCellsGzipBytes,
      editingItemsGzipBytes: BUNDLE_CAPS.editingItemsGzipBytes,
      // Row mode: 15,875 B at its landing (2026-12-24) plus 3%, under the 16,400 of the council.
      editingRowsGzipBytes: plus3(15_875),
      editingCellsMinBytes: 73_875,
      editingItemsMinBytes: 49_201,
    },
    reported: ["editingBothGzipBytes"],
    regressionKey: null,
    measuredBy: ["T-BN-07"],
    gatePhase: "P12",
    gating: true,
  },
  {
    id: "PF-BUNDLE-CANARY",
    metric: "Tree-shaking canaries: `useGridApi` (core external) and `GridConfigError` alone",
    budget: "<= 3.5 KB and <= 0.5 KB gzip",
    unit: "bytes",
    limits: {
      canaryReactGzipBytes: BUNDLE_CAPS.canaryReactGzipBytes,
      canaryCoreGzipBytes: BUNDLE_CAPS.canaryCoreGzipBytes,
    },
    regressionKey: null,
    measuredBy: ["T-BN-07"],
    gatePhase: "P3",
    gating: true,
  },
];

export const budgetById = (id: string): PerfBudget | undefined =>
  PERF_BUDGETS.find((budget) => budget.id === id);
