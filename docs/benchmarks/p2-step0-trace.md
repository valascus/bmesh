# P2 Step 0 — trace breakdown of today's code

Phase v2-02 §4 asks for trace evidence on mount, vertical scroll and horizontal scroll before the
render-layer work starts. This is the evidence the D-31 council needs.

## How it was measured

- Code: `feat/v2-execution` plus the Step 0 commits. Step 0 changes no runtime render path except
  the live region, which is now written imperatively.
- Page: the bmesh perf page (`apps/examples`, `vite.perf.config.ts`). It was built with
  `--minify false` so that function names are readable. React is the build the perf page bundles.
  It is the profiling build: `logComponentRender` and `logComponentEffect` appear in the profile.
- Setup: Chromium (Playwright), CDP CPU throttle 4×, viewport 1600×1000, 100k flat synthetic rows,
  and a zero-latency adapter.
- Tool: `perf/browser/trace-breakdown.perf.spec.ts`, which is opt-in. Run it with:

  ```sh
  bun --cwd apps/examples x vite build --config vite.perf.config.ts --minify false
  PERF_TRACE=1 bun x playwright test --config playwright.perf.config.ts trace-breakdown
  ```

  Each scenario runs twice. The first run is a plain CDP trace, which gives the time buckets. The
  second run adds the V8 sampling profiler at 200 µs, which gives the top functions.
- Buckets: self time per trace event on `CrRendererMain`.
  - **scripting**: FunctionCall, EvaluateScript, TimerFire, EventDispatch, FireAnimationFrame and
    RunMicrotasks.
  - **style**: UpdateLayoutTree.
  - **layout**: Layout, UpdateLayerTree and HitTest.
  - **paint**: PrePaint, Paint, Layerize and Commit.
  - **gc**: garbage collection.
  - **task overhead**: RunTask self time.
- **Idle / vsync wait** is the trace window's wall time minus main-thread busy time.
- Raw output: `perf/results/trace-breakdown.json` (gitignored). These numbers come from one run on
  one laptop. Expect ±10–15 % between runs.

## Mount (flat 100k, root.render → first rows painted)

The driver reported 262 ms (the reference number is 231.7 ms).

| Bucket | ms | % of busy |
|---|---:|---:|
| scripting | 154.4 | 57 % |
| paint (pre-paint, paint, layerize, commit) | 49.5 | 18 % |
| layout | 36.6 | 14 % |
| style | 16.8 | 6 % |
| task overhead + gc | 13.4 | 5 % |
| **main-thread busy** | **270.5** | |
| idle / vsync wait | 3.8 | |

Top self-time functions (share of all samples):

| Function | ms |
|---|---:|
| `logComponentEffect` (React profiling build) | 31.2 |
| `logComponentRender` (React profiling build) | 26.1 |
| `performance.now` (mostly React's profiling timers) | 13.4 |
| `setAttribute` | 10.9 |
| `setValueForStyle` and `setValueForStyles` | 13.4 |
| `appendChild` | 4.6 |
| `commitRoot` | 4.1 |

What this shows:

- About **57 ms (21 %) of mount is the React profiling build's component tracks.** Timing a
  production React build, as §4 already requires, removes that cost at no engineering effort.
- At 4× throttle the main thread is busy for the whole window, so vsync wait is about 4 ms. The
  17–33 ms of wait the plan estimated shows up only without throttling.
- The rest of the scripting time is spread thinly across React match and commit and DOM
  attribute and style writes. That matches the plan's "39 rows × 34 cells, two components each".
  Host cells and a first commit of only the visible columns are the levers.
- Layout, paint and style together take about 103 ms (38 %). Dropping `.bmesh-cell-positioner`
  (about 700 nodes) and the empty panes reduces this.

## Vertical scroll (1 row/frame, 120 frames)

The rAF interval was 16.7 ms at p50 and 33.4 ms at p95.

| Bucket | ms total | ms / frame | % of busy |
|---|---:|---:|---:|
| paint | 1,230.4 | 10.3 | 49 % |
| scripting | 689.5 | 5.7 | 27 % |
| task overhead | 317.0 | 2.6 | 13 % |
| layout | 214.5 | 1.8 | 9 % |
| style | 57.0 | 0.5 | 2 % |
| **main-thread busy** | **2,512.8** | **20.9** | |
| idle / vsync wait | 75.5 | 0.6 | |

Top self-time functions:

| Function | ms | Notes |
|---|---:|---|
| `t5` in `viewport.tsx` | 349.6 | 10 % of samples. This is the passive effect that runs when `view.scrollTop` changes. It reads `element.scrollTop`, which forces a synchronous layout. It exists because `scrollTop` is in the Viewport's React slice (§1, "Scroll out of React"). |
| `logComponentEffect` and `logComponentRender` (profiling build) | 189.0 | |
| `setAttribute` | 33.9 | |
| `commitRoot` | 29.1 | |
| `removeChild` | 23.5 | |
| `setValueForStyle` | 21.3 | |

What this shows:

- **Paint is half of every frame.** The per-row sticky panes and positioners make each scrolled
  row a layerization and paint job. The `.bmesh-pane:empty` fix already removed the empty panes.
  The next levers are dropping the positioners and having fewer composited layers per row.
- In scripting, the largest single item is the scroll-sync effect that forces layout. Taking
  `scrollTop` out of every React slice removes it, together with the same-window commit.

## Horizontal scroll (12 px/frame, 100 frames)

The rAF interval was 16.7 ms at p50 and 100 ms at p95.

| Bucket | ms total | ms / frame | % of busy |
|---|---:|---:|---:|
| paint | 1,399.2 | 14.0 | 43 % |
| scripting | 902.4 | 9.0 | 28 % |
| layout | 473.3 | 4.7 | 14 % |
| style | 248.4 | 2.5 | 8 % |
| task overhead + gc | 248.9 | 2.5 | 8 % |
| **main-thread busy** | **3,275.3** | **32.8** | |
| idle / vsync wait | 64.4 | 0.6 | |

Top self-time functions:

| Function | ms | Notes |
|---|---:|---|
| `scrollRun` (driver) | 297.3 | **A harness artifact.** `el.scrollLeft += delta` reads `scrollLeft`, which forces layout, and the profiler charges that layout to the caller. |
| `logComponentRender` and `logComponentEffect` (profiling build) | 197.2 | |
| `performance.now` | 72.2 | |
| `setValueForStyles` | 59.8 | |
| `set` in `horizontal-window.ts` | 41.5 | One `style.transform` write per row strip per frame (N+1 writes). |
| `VirtualRowImpl`, `updateSimpleMemoComponent`, `shallowEqual` | about 70 | Rows still re-render when the column window shifts. |

What this shows:

- **Per-row transform writes drive both the style cost and the paint cost.** Each row strip gets a
  new `transform`, which invalidates its style and repaints its layer. Style takes 2.5 ms/frame,
  five times the vertical figure.
  - The fix keeps D-5: write one transform or CSS variable per pane container.
  - The same change removes the `set` loop.
- The column-window shift re-renders rows (`VirtualRowImpl`). The cached prefix with hysteresis
  in §4 targets this.
- The driver's read-modify-write of `scrollLeft` adds a forced layout per frame that the finance app
  would not have. The harness should write absolute offsets. That is a stream (a) harness task.

## Implications for the council (D-31)

- Timing a production React build removes about 21 % of mount by itself, and 6–8 % of each
  scroll frame.
- These are throttled numbers. The plan's estimate of 45–56 ms per grid at 4× after the fixes
  needs all of the following:
  - production React;
  - a first commit of visible rows × visible columns;
  - host cells;
  - no positioners;
  - lazy header controls.
- On scroll, paint is the largest bucket. Reaching PF-SCROLL (12 ms p95) depends on cutting layers
  per row as much as on cutting React work.
