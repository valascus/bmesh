# P2 perf push — production-React timing, gates, and what is left

Phase v2-02 §4 gates, measured after the harness-fidelity work. Chromium (Playwright), CDP CPU
throttle 4×, viewport 1600×1000, 100k flat synthetic rows, zero-latency adapter, this laptop.
Timing runs on the **production** React build; commit counts come from a second, untimed pass on
the profiling build (`dist-perf/profiling/`). "Now" is the median of 5 runs of
`PERF_HOSTS=bmesh bun run test:perf:browser` (`perf/median.ts`; each run ~1.5 min). Deterministic
counts are from `bun run test:perf:commits` (happy-dom).

## Table

| Metric                       |        P0 baseline | After grind (brief) |                                                                Now (median of 5) |                      Budget | Gate                                               |
| ---------------------------- | -----------------: | ------------------: | -------------------------------------------------------------------------------: | --------------------------: | -------------------------------------------------- |
| PF-SCROLL p95 (1 row/frame)  |           655.4 ms |             28.8 ms |                                                     37.4 ms (p50 28.2, p99 47.9) |                       12 ms | red, non-gating                                    |
| PF-HSCROLL p95 (12 px/frame) |           278.2 ms |             38.0 ms |                                                               55.1 ms (p50 32.9) |                       10 ms | red, non-gating                                    |
| PF-MOUNT (flat 100k)         |         509.6 ms ¹ |            164 ms ¹ |                                        152.4 ms ² (first-rows commit at 65.9 ms) |                       60 ms | red, council (D-31)                                |
| PF-DOM (per grid)            |            8,083 ³ |             2,331 ³ |                                                                            1,339 |                       2,500 | **green, gating**                                  |
| PF-COMMITS                   |  2 / window change |                   1 |                       1 per window change, 0 same window, 1/frame in the browser |                     ≤ 1 / 0 | **green, gating**                                  |
| PF-CELLS                     |                  — |                   — | 2 renders per entered row (app renderers only; host cells 0), 0 for staying rows |           ≤ visible columns | **green, gating**                                  |
| PF-OVERSCAN                  |                  — |                   — |                                49 mounted after a 1-row scroll (29 visible + 20) |   ≤ visible + 20 + retained | **green, gating**                                  |
| PF-DRAG                      |                  — |                   — |                                                              0.8 commits / frame |                         ≤ 1 | **green, gating**                                  |
| PF-FOCUS                     | 5,372 cell renders |                   — |                                           0 cell renders; 23.5 ms dispatch→paint | ≤ 2 cells; ≤ 3 ms scripting | renders green; scripting ms unmeasured, non-gating |
| PF-SELECT                    |            51.5 ms |                   — |                     17.7 ms toggle, 24.8 ms select-all (to paint); 0 row renders |                ≤ 8 ms paint | red, non-gating                                    |

¹ Profiling React, `root.render` → rAF-polled paint. ² Production React, `performance.measure` from
`useGridApi` construction to the paint after the first data-row commit. ³ Whole document
(`Memory.getDOMCounters`); "now" counts elements under the grid root, as §10.2 defines it (the
document count is 2,339).

The scroll and h-scroll numbers are **higher** than the brief's "now" column. Run-to-run spread on
this laptop is large (single runs ranged 32–37 ms p95 for vertical and 48–55 ms for horizontal), and
the absolute-offset driver (no `scrollTop +=` forced layout) plus the production build changed what
is measured. Treat the brief's column as a different harness, not as a regression.

### Reference workload (`perf-finance-split`, informational)

`perf/browser/finance-split.perf.spec.ts`, two grids, 200k rows each, 120 ± 40 ms latency, production
React, median of 5 runs:

| Measure                                                |                           Value |
| ------------------------------------------------------ | ------------------------------: |
| Mount wall time (both grids painted, network included) |                        743.8 ms |
| Main-thread busy during that window (network excluded) | 656.8 ms, about 328 ms per grid |
| DOM nodes per grid                                     |                   2,038 / 2,039 |
| Vertical scroll 1 row/frame, left grid                 |       p50 22.0 ms, p95 107.1 ms |
| Horizontal scroll 12 px/frame, left grid               |          p50 1.5 ms, p95 3.5 ms |

The finance fixture's vertical p95 is dominated by frames that land new blocks (a 50-row request cap
and 120 ms latency): it is a P3 block-cache workload as much as a render one. Its horizontal scroll
is within budget. The flat page's is not, which points at the 34-column, all-text flat fixture: see
below.

## Fixes and their deltas

| Change                                                                                             | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Harness: production React for timing                                                               | Mount 180.1 → 143.1 ms on the same code (single runs, profiling → production). This is the 21 % the Step 0 trace predicted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Harness: marks from `useGridApi` construction, MutationObserver for the first-rows commit          | Removes the rAF polling delay. Now reports the first-rows commit separately (≈ 55–66 ms).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Harness: absolute scroll offsets in the driver                                                     | Removes the forced layout per frame that `scrollTop +=` charged to the run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Header, group rows and pinned-row panels: one `--bmesh-scroll-x` write per pane container (D-P2-1) | Measured as neutral within noise (48.5 → 55.1 ms p95; one run vs a median of 5). Committed as `7ddc2f1`, then **reverted** in `4a55090` together with the fix below, because the combined change broke `test:browser`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **H-scroll double movement (bug, still open)**                                                     | Confirmed with a screenshot pair and a probe. At `scrollLeft = 300`, the header cell moves 300 px but the body cell moves 600 px, because native scroll and the strip translate both apply. A fix in `7ddc2f1` put the body rows in a sticky layer as wide as the viewport's client box, so only the pane variable moves them. With it, header and body cells were both at 680 px, and it kept D-5 without adopting native x-scroll. It broke the 7 `bmesh-themes.spec.ts` screenshots and keyboard.spec `one working tab stop after wheel-scrolling…`, so it was reverted (`4a55090`). The P2 numbers in the table were measured WITH `7ddc2f1`. |

### H-scroll: alignment fix, then native Body x-scroll (2026-12-21, second push)

PF-HSCROLL p95, flat page, production React, 4x, `PERF_HOSTS=bmesh`, single runs (the perf port
was overridden locally because another worker held 48318):

| Code                                                                   | Runs (p95 ms)       | Median | Vertical 1 row/frame p95 | PF-MOUNT flat 100k (first-rows commit) | PF-DOM |
| ---------------------------------------------------------------------- | ------------------- | -----: | -----------------------: | -------------------------------------: | -----: |
| Base `11f3d51` (double movement, rows translate AND scroll natively)   | 46.7, 38.5          |   42.6 |               31.3, 33.8 |       165.3, 140.5 ms (63.5, 56.1 ms) |  1,339 |
| `76c4376`: `7ddc2f1` re-applied + pinned widths + retained-row fix     | 48.7, 44.5          |   46.6 |               36.1, 41.1 |       133.5, 161.8 ms (56.8, 55.9 ms) |      — |
| `6fd6bf9`: native Body x-scroll + adaptive column window (amended D-5) | 20.1, 22.5, 20.5    |   20.5 |         48.9, 42.8, 50.5 |  230.6, 217.4, 204.8 ms (100, 98, 94) |  2,122 |

- Native x-scroll halves PF-HSCROLL (42.6 → 20.5 ms p95; p50 25 → 13.6 ms; 0 long tasks; rAF p95
  16.7 ms, i.e. no dropped frames on most runs). It does **not** yet beat another grid's 19.2 ms
  by 15 % (needs ≤ 16.3 ms); no paired other-grid run was possible here (OTHER_GRID_ROOT not installed).
- The adaptive window mounts all 34 columns (budget ⌊1,400 / 39⌋ = 35), so h-scroll never
  re-windows, but every entered row now builds 34 cells instead of ~21: vertical p95 rose
  (≈ 33 → 49 ms) and the first-rows commit of PF-MOUNT rose (≈ 60 → 97 ms; total ≈ 150 → 217 ms).
  The §4.2 "first commit = visible rows × visible columns, overscan next frame" fix is now the
  lever for both; until it lands, PF-MOUNT is worse than before this change.
- PF-DOM stays green (2,122 ≤ 2,500); PF-COMMITS, PF-CELLS, PF-OVERSCAN, PF-DRAG green.
- Why the reverted `7ddc2f1` broke things: (1) the theme baselines had captured a broken body:
  pinned host cells carried no width (ID pane 24 px vs header 96 px), so every column sat 72 px off
  its header even at `scrollLeft = 0`; the re-baselined screenshots are the aligned rendering.
  (2) The keyboard tab-stop test was already flaky on the base (1/8), 2/8 with `7ddc2f1`: the
  retained focused row was a separate React parent, so a row crossing the window edge remounted and
  dropped DOM focus to `<body>`. It now shares the window rows' keyed array (24/24 green).
- §4.2 mount fixes: "Body measured in a layout effect before `start()`" landed separately
  (`350fa6d`, `deferUntilSized`) and is included in the `6fd6bf9` rows. The other three (first
  response in the same task, visible-only first commit, lazy header controls) are still open.

The §4.2 mount fixes were not done in this push. These are: Body measured in a layout effect before
`start()`, the first response published in the same task, a first commit of the visible columns with
overscan in the next frame, and lazy header controls. The 75-minute budget went to harness fidelity
and the double-movement bug.

### Landing the double-movement fix (left work, about 1–2 h)

- Re-apply `7ddc2f1`.
- Find out why the theme screenshots differ at `scrollLeft = 0`. Candidates:
  - the width of the rows layer before the first measure;
  - pinned panes no longer being sticky in RTL;
  - stacking (`z-index`) of the panes.
- Find out why the tab-stop test loses focus after a wheel scroll. Candidate: focus/`scrollIntoView`
  under a sticky ancestor.
- Re-baseline the screenshots only if the difference is intended.

### H-scroll layerization and one-commit sort (2026-12-22)

- **Cause.** Layerize ran 7-9 ms in every h-scroll frame (4x). Isolated on the flat page, moving only the header:

  | Containment of the ~1,300 body cells          | Layerize per frame |
  | --------------------------------------------- | -----------------: |
  | `overflow: hidden` + `contain: content`       |             7.1 ms |
  | `overflow: visible` + `contain: layout style` |             9.0 ms |
  | `overflow: hidden` alone                      |             5.9 ms |
  | `overflow: visible` + `contain: style`        |             1.0 ms |

  The overflow clip, paint containment and layout containment each cost about the same, so all three must go.
- **Fix.** A plain-text cell whose text certainly fits gets `data-bmesh-fits` (`rendering/cell-fit.ts`) and only
  `contain: style`. The rest keep the clip. Fit = sum of canvas character advances x 1.15 + 2 px + padding and
  border, against the known column width; the line must also fit the row height.
- **What re-decides (2026-12-22 review).** One hidden copy of a cell per column and pane, in an even and an odd
  row, resizes under any rule for that column. Row and cell states (selected, open, expanded, focused, hovered,
  range, flash, highlighted, row format) are not detected: static CSS keeps their clip. Not covered: a rule that
  names single rows or cells some other way (`:nth-child`, an app attribute); use `rowFormat` or `highlight`.
  A/B against the previous build, 28 interleaved h-scroll pairs each: p50 0.73x and 0.73x, p95 0.65x (was 0.71x),
  p99 0.81x (was 0.85x). Single runs of p99 swing between 0.73x and 1.21x with either build.
- **Cost of the check.** About 13 ms at 4x per mount, of which about 6 ms is a style recalculation the frame needs
  anyway. Entering rows only add up advances (about 0.9 ms at 4x for a full sort).
- **V-scroll** (unpaired, 1 row/frame): p50 38 to 23 ms with the clips off.
- **Next lever for h-scroll.** An opaque Body scroller plus a header that is not moved by a main-thread transform
  skips Layerize altogether (0.1 ms per frame, p95 5.7 ms in a CSS experiment). `will-change` and a native header
  scroller did not reach it; a scroll-driven animation is untested.
- **Sort.** One urgent commit (was two) plus the fill. The query plan runs in a microtask, a stale background fill
  is dropped, and rows are flex instead of grid (layout per sort 24 to 13 ms). Scripting is about 27 ms of a
  55-60 ms sort at 4x. Next lever: creating and removing every row (keyed by row id) and the 120 ms fill, which
  lands inside the next sort when the machine is slow.

## Where the remaining time goes

### PF-MOUNT (D-31 evidence)

- **Definition:** per grid, visible rows, production React, `performance.measure("bmesh:mount")`.
  It runs from the `bmesh:mount:start` mark, set when `useGridApi` constructs the api, to the paint
  after the first data-row commit. Flat 100k, 4×, median of 3 per run and of 5 runs.
- **Number:** 152.4 ms.
- **Breakdown:**
  - start → first data-row commit: 65.9 ms. This is scripting: React render and commit of 39 rows ×
    (3 + window) cells, host-text writes, and the composer.
  - first-rows commit → painted frame: about 86 ms. This is style, layout, pre-paint and paint for
    about 1,340 nodes, plus the passive-effect resize commit and the fill commits that React runs
    before that frame. In the Step 0 trace, style, layout and paint together were 103 ms
    (38 % of busy time).
- **Estimated floor after §4.2:**
  - Scripting: a single data commit and a first commit of visible columns only should cut it to
    about 35–45 ms.
  - Rendering pipeline: with no positioners and no sticky panes, about 40–50 ms remains for one
    1600 × 1000 grid at 4×.
  - Total floor: about 80–95 ms.
- **Proposal for the council:** reopen PF-MOUNT at **floor + 15 % ≈ 95–110 ms** per grid at 4×, to
  be confirmed by one trace after the §4.2 fixes land. Unthrottled, the same measure is roughly a
  quarter of this.
- **What would be needed for 60 ms:** cut the first frame's rendering pipeline to ≤ 20 ms at 4×.
  That likely means a smaller first paint (visible rows only, about 30 instead of 39, and visible
  columns only), with no overscan until the next frame.

### PF-SCROLL (37 ms p95 vs 12)

- Commits are already at 1 per window change.
- Step 0's trace attributes half of each frame to paint and layerization.
- Not done here: a fresh production-build trace of the p95 frames. Run
  `PERF_TRACE=1 bun x playwright test --config playwright.perf.config.ts trace-breakdown` after
  `bun --cwd apps/examples x vite build --config vite.perf.config.ts --minify false`.
- Expected levers:
  - remove `.bmesh-cell-positioner` for host cells (it still wraps component cells);
  - once the double-movement fix lands, rows no longer move sideways, so body pinned panes need no
    `position: sticky` (fewer layers per row);
  - one row-state listener.
- Floor estimate: about 10–14 ms at 4×. That is reachable, but only with paint work.

### PF-HSCROLL (55 ms p95 vs 10)

- React does about 0.03 commits per frame, so h-scroll is not React work.
- Each frame, the `--bmesh-scroll-x` change restyles every strip and **repaints** every visible
  cell's text, because the strips are not composited.
- The finance fixture's 12 visible main columns scroll at 3.5 ms p95. The flat fixture's 34 text
  columns (about 1,300 cells) do not.
- Next lever, which stays inside D-5: `will-change: transform` on the pane strips, so a frame is a
  compositor-only move.
  - It must be measured against layerization cost (39 layers).
  - If it misses 10 ms, native x-scroll is the D-P2-1 fallback, which needs owner approval.

### PF-SELECT (17.7 / 24.8 ms vs 8)

- 0 row renders.
- Select-all re-renders only the mounted rows' app-renderer cells (78 = 39 × 2).
- The time to paint is mostly the paint of the selection style on all mounted rows at 4×.
- Not traced in this push.

## Gating set in `perf/budgets.ts`

- **Gating** (green): PF-COMMITS, PF-CELLS, PF-OVERSCAN, PF-DOM and PF-DRAG.
- **Non-gating:**
  - PF-SCROLL, PF-HSCROLL and PF-SELECT: red, see above.
  - PF-FOCUS: scripting ms is not measured yet.
  - PF-MOUNT: council, D-31.
