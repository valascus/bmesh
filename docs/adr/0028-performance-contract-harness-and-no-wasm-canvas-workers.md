# Performance contract, harness and the no-WASM/canvas/worker stance

Status: Accepted (2026-12-21). Source: master plan `the v2 plan` D-1, D-2, D-31, §10 (§10.2 budgets, §10.3 harness layout, §10.5 baseline policy), R-NFR-01, R-NFR-07.

bmesh's reason to exist is fast, predictable grids over large server-side data. Without numbers that CI enforces, "fast" decays into opinion, and without a stated rendering stance every slow profile invites a rewrite in a different technology. Three decisions fix both.

## Decision 1 (D-1): the grid stays DOM and TypeScript

No WASM, canvas, OffscreenCanvas or render workers. Client time goes to React diffing (about 3k cell renders per scroll event in the v1 code), layout and style. Resident data is at most a few thousand rows, and marshalling row objects into WASM costs more than the work it would save. Canvas would remove custom React cells, menus, checkboxes, the ARIA treegrid and copy.

**Revisit trigger.** A profile after P2 with more than 30% of p95 frame time in non-DOM JavaScript, or a product need to hold 200k or more rows client-side with local filter, sort and group.

## Decision 2 (D-2): no workers in v2

Materialisation is capped at about 1k rows, export is server-side and paste is capped at 500 rows, so there is no client path worth moving off the main thread. The seam stays open: every adapter method is async and takes an `AbortSignal`, so a worker-backed adapter can be added without a core change.

**Revisit trigger.** A client path that parses or materialises more than 50k rows.

## Decision 3 (D-31): the §10 budgets are the contract

The §10.2 table (PF-SCROLL, PF-COMMITS, PF-CELLS, PF-HSCROLL, PF-OVERSCAN, PF-DOM, PF-FOCUS, PF-SELECT, PF-SELECTALL-1M, PF-DRAG, PF-GROUP, PF-EXPANDALL, PF-JUMP, PF-PATCH, PF-BURST, PF-MOUNT, PF-MEM, PF-LEAK, PF-MAXROWS, PF-FETCH-0, PF-FETCH-DUP, PF-FETCH-QUERY, PF-FETCH-REFRESH, PF-TYPE, PF-PASTE, PF-BUNDLE) is the performance contract. The converged numbers: scroll p95 12 ms and p99 20 ms; overscan 10 rows; heap 40 MB per grid; patches 1,000/s sustained plus a 5,000-patch burst; horizontal scroll p95 10 ms; focus 3 ms; selection 4 ms; fling at most 6 requests; 15% regression gate; 2,000,000 rows. The reference workload is one fixture, `perf-finance-split` (2 grids of 200k rows over the seeded `createLatencyAdapter`, 120 ms ± 40 ms, seed 20261221), measured on `ubuntu-latest`, headless Chromium, CDP CPU throttle 4×, against a built bundle.

### Harness layout

- `perf/`: `baseline.json` (committed p50/p95/p99, counts, DOM and heap per metric id), `budgets.ts` (§10.2 as data, the single source for CI and docs), `compare-perf.ts` (fails on a budget breach or a regression over 15% against the baseline), the bundle checks (`bundle-size.ts`, `check-bundle.ts`) and `perf/browser/` (the Playwright specs of the perf config, `playwright.perf.config.ts`).
- `docs/benchmarks/`: the human-readable record. `report.md` has the before and after tables, `baseline/` and `after/` the raw runs and `council/` how the plan was agreed. `docs/benchmarks/report.md` is the reference for the perf-grind after-numbers (the `perf/grind-v1` branch, median of 3 runs).
- `packages/core/bench/` (vitest bench) and `packages/react/src/__perf__/` (deterministic React Profiler commit counts) cover the node-side and render-count gates. Browser memory scenarios live in `apps/examples/tests/perf/` (T-LC-06 / PF-LEAK, `memory.perf.spec.ts`).

### Baseline policy (§10.5)

1. P0 records the baseline of today's code. It is a record, not a gate, until the phase that owns the metric.
2. A metric becomes a gate in its owning phase: PF-FETCH-0/DUP/QUERY and PF-BURST in P1; PF-SCROLL/COMMITS/CELLS/HSCROLL/OVERSCAN/DOM/FOCUS/SELECT/DRAG/MOUNT/MAXROWS in P2; PF-JUMP/MEM/LEAK and PF-FETCH-REFRESH in P3; PF-GROUP/EXPANDALL in P4; PF-SELECTALL-1M in P5; PF-PATCH in P8; PF-TYPE/PASTE in P12; PF-BUNDLE from P0.
3. A gate is the absolute budget and at most 15% p95 regression against the committed baseline.
4. Baseline updates are explicit PRs touching only `perf/baseline.json`, with the run artifact and a reviewer sign-off. Improvements may be re-baselined in the PR that produced them.
5. A timing gate that fails once and passes on two reruns is logged as flaky; two flaky logs on one metric in a week open an issue. Deterministic gates (commit, fetch, DOM and request counts) are exact.

### PF-MOUNT: the budget is open, not relaxed

The P0 baseline of today's code is **509.6 ms** at 4× throttle (flat 100k, `root.render` to first data rows, median of 3; `perf/baseline.json`), against the **60 ms** budget. The perf grind brought the same scenario to 231.7 ms (and 211.7 ms for 100k, 180.1 ms for 1M); see `docs/benchmarks/report.md`. That is still about 4× over budget. D-31 and §10.5(2) say that when the P0 baseline exceeds 60 ms the budget is reopened with the council rather than silently relaxed. The budget stays at 60 ms in `perf/budgets.ts` and PF-MOUNT is not a gate until P2.

## Considered Options

- **WASM columnar engine or canvas rendering**: rejected (D-1). No client-side analytics need at 250k rows or more; canvas loses custom cells, ARIA and copy.
- **Worker materialisation, worker CSV parsing**: rejected (D-2). The caps (1k and 500 rows) make them moot.
- **Gate every metric from P0**: rejected. Today's code fails most budgets, so a day-one gate would be permanently red or permanently waived. Gating in the owning phase keeps each gate meaningful.
- **Relax PF-MOUNT to the measured number**: rejected (D-31). It would hide a 4× gap that P2's render rewrite is meant to close.

## Consequences

- Every performance claim has a metric id, a fixture and a committed number. Regressions beyond 15% fail CI.
- Open item: **PF-MOUNT must be reopened with the council** (baseline 509.6 ms, after perf grind 231.7 ms, budget 60 ms) before P2 turns it into a gate. Owner: the v2-execution coordinator.
- The 60 ms budget, the harness and `perf/baseline.json` are the only places the numbers live; docs link to them rather than copying them.
- A future WASM, canvas or worker proposal must cite the revisit trigger above and a profile that meets it.
