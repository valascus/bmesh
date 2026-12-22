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

## Amendment 2026-12-21 (council v2-budgets r2, owner sign-off)

Council round 2 (Opus 5.5 high, Fable 5.2 high, Gemini Neon high) was unanimous on R2-1 to R2-3 and matched R2-4. D-31 delegates budget reopening to the council, so these amend Decision 3 and the PF-MOUNT section above. Record: `docs/benchmarks/council-v2-budgets/{brief,r2-proposal,r2-outcome}.md`. Master plan: R-NFR-07, D-31, §10.2, §10.6.

### PF-BUNDLE: the consumer bundle, with caps and a ratchet

- **Measurement.** `perf/consumer-bundle.ts`: Bun, minified, tree-shaken, `NODE_ENV=production`, gzip level 9, React and react-dom external. Three gating scenarios: (b) core-only, (a) typical (core + `<BMesh>` / `useGridApi`), and a canary (`useGridApi`-only import). The whole-dist gzip (`perf/check-bundle.ts`) and the full-namespace (c) figures are report-only. The "P0 + 15% / + 10%" budget is retired because it priced every export and JSDoc comment of the unminified dist, so it measured what a consumer never pays.
- **Caps through P9 exit.** (b) ≤ 60 KB, (a) ≤ 110 KB, canary ≤ 5 KB. `@bmesh/editing` ≤ 14 kB, `@bmesh/multi-grid` ≤ 3 kB and `@bmesh/adapter-server` ≤ 16 kB are unchanged, measured as the bytes added on top of (a).
- **Ratchet.** Baseline `perf/bundle-baseline.json` (v2), recorded at HEAD. A PR may add at most 2% unless it is a phase-landing PR. Each phase declares its byte allowance before work starts (`perf/bundle-allowances.json`, default ≤ 4 KB gzip on (a)); the baseline moves only in that phase's landing PR, within the allowance; the allowances sum to less than the caps. Exceeding an allowance or a cap reopens the council. Editing `perf/budgets.ts` to pass is never acceptable.
- **Gating.** (a) and (b) gate from the PR that switches the measurement, so the gate is never off. The canary gates from P3 exit at the latest, with the React pure-annotation fix.
- **Architecture rule.** Features only some grids use (P7 to P9 views, live, linking, output, the optional totals UI, the view token, money) ship as opt-in imports; a flat grid's (a) and (b) must not grow when they land. At P9 exit the baseline freezes and later growth is capped at +10%.

### PF-MOUNT: definition, provisional gate and final lock

- **Definition.** Per grid, flat-100k zero-latency page, production React, 4× CDP throttle, `performance.measure("bmesh:mount")` from `useGridApi` construction to the first painted frame where every viewport-visible row and column has data, median of 5, viewport fixed at **1440×900**, with a first-rows-commit sub-metric. The 1600×1000 P2 measurements are superseded.
- **Provisional.** The absolute limit does not gate until the §4.2 fixes land. A 15% regression gate against the HEAD median at 1440×900 is active now.
- **Final lock.** After all four §4.2 fixes and the h-scroll double-movement fix (`7ddc2f1` or its R2-4 replacement), M is the 5-run median with a production trace showing at most 1 data-row commit before first paint: M ≤ 52 ms → 60 ms; 52 < M ≤ 87 ms → min(100 ms, ceil5(M × 1.15)); M > 87 ms → the council reopens, never raised automatically. First-rows-commit sub-gate: min(45 ms, ceil5(measured × 1.15)). The lock lands before P2 closes and before P4 starts.
- **Reference hardware.** CI (`ubuntu-latest`) is the reference. A laptop lock is provisional, and the same formula is re-applied to the first CI median, in either direction.
- **Two clocks.** The absolute gate uses the marks above. The another grid comparison uses the host-neutral clock `root.render` to first painted rows.

### PF-VS: never lose to another grid (new)

Owner directive: bmesh never loses to another grid v3 in a shared benchmark. The gate is master plan §10.6, implemented by `perf/vs-server.ts`, with the current table in `docs/benchmarks/vs-server.md`.

- **Scope.** Every scenario both hosts implement in `perf/browser/grid.perf.spec.ts`; another grid pinned at v3.2.1 and re-pinned at each phase exit in its own PR.
- **Method.** Production React for both hosts, interleaved, 1440×900, 28 px rows, 32 columns, 4× throttle, 5 paired runs, host-neutral clock.
- **Win rule.** Timings, heap, bytes: `median(bmesh) ≤ 0.85 × median(server)` and at least 4 of 5 paired wins. Counts: `bmesh ≤ server`; for requests also rows fetched and time to real rows. A tie is a loss. The owner's wording: "0.85x + 4/5 is the **minimum**; we should always try to go further ahead; where it can't be reached, each case is handled case by case."
- **Gating.** At phase exits and nightly, not per PR (2 × 5 runs exceed the 10-minute job). Rows already won gate now as a ratchet; h-scroll, sort and filter at P2 exit; requests at P3 exit; grouped mount and group toggle at P4 exit; everything from P9 exit.
- **Considered and rejected.** A per-PR PF-VS (over the job budget); a pure "bmesh ≤ server" rule (a tie or noise would pass and the owner's directive is "never lose"); profiling React for the comparison (it costs about 21% of mount and only on one side of a historical report).

### Consequences of the amendment

- The 60 ms mount target survives as a reported target; the gate is provisional until the lock rule runs.
- PF-SCROLL, PF-HSCROLL and PF-SELECT stay red and non-gating, each with a dated fix task in the P2 plan, green or back to the council before P2 closes.

## Amendment 2026-12-22 (council v2-budgets r3)

Unanimous (Opus 5.6, Fable 5.2, Gemini Neon, all high). Record: `docs/benchmarks/council-v2-budgets/r3-outcome.md`. It amends the PF-BUNDLE part of the amendment above; the caps of 60 KB on (b) and 110 KB on (a) do not change.

- **Canaries.** `useGridApi` with `@bmesh/core` external ≤ 3.5 KB, and `GridConfigError` alone from core ≤ 0.5 KB. Both gate. The 5 KB canary was a mistake: `useGridApi` reaches `createGrid`, so with core bundled it can never be smaller than most of (b). It is reported only.
- **Overruns accepted and recorded.** Between `a5384ab` and `31c37ae`, (b) grew from 43.3 to 58.2 KB and (a) from 81.0 to 98.9 KB. P3 and P4 had 4 KB each. P2 had no allowance; the React share, (a) minus (b), grew by 3.0 KB and counts against the cap only.
- **Interim baseline** at `31c37ae`, downward only until the re-record at P4 exit.
- **Room before features.** P5 and P7 get their allowances when (b) < 55.0 KB and (a) < 102.0 KB are measured at P4 exit, and P5 does not land before that. P8 and P9 get none on (a). If a target is missed, the council chooses between grouping as an opt-in import (owner decision) and a higher (b) cap, with measured numbers.

## Amendment 2026-12-22, second (council v2-budgets r4)

Unanimous (Opus 5.6, Fable 5.2, Gemini Neon, all high). Record: `docs/benchmarks/council-v2-budgets/r4-outcome.md`.

- **Core-only.** (b) reached 54.5 KB after the size work and 55.1 after the fetch fixes. The P4-exit target becomes 56.0 KB with child rows included. P5 gets 2 KB on (b) and P7 1 KB, which leaves 1 KB that only the council can assign. The cap stays 60 KB.
- **Opt-in features.** Child rows are opt-in. Row selection is opt-in in `createGrid` and passed by `useGridApi`; that is provisional, breaks headless callers that select today, and waits for the owner. A method of a feature that is not turned on returns an error or warns in development. The size of the core with both turned on is reported.
- **PF-GROUP.** "16 ms to paint" is below what the browser needs to insert a window of data rows, and the harness reported a collapse as the toggle. The metric is now script plus style and layout, for expand and collapse apart, against a floor measured in the same run.
