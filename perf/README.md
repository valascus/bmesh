# Perf contract

Master plan §10 (`the v2 plan`) as code. The measuring
harness is the existing one (see `docs/benchmarks/README.md`); this directory adds the contract layer
on top and only reads the harness output.

| File                 | Role                                                                                                                                                                                                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `budgets.ts`         | §10.2 as data: metric id, limits, measuring test IDs, owning gate phase (§10.5(2)), `gating`. `PF-BUNDLE` gates from P0; `PF-FETCH-0`, `PF-FETCH-DUP`, `PF-FETCH-QUERY` and `PF-BURST` from P1. `exact` pins deterministic counts (any deviation, up or down, fails). |
| `metrics.ts`         | Maps harness outputs in a results dir onto the metric ids (`PF-SCROLL`, `PF-MOUNT`, `PF-BURST`, ...). Unmapped ones are `not-measured-yet` with the phase that adds them.                                                                                             |
| `baseline.json`      | Committed record of today's code (commit SHA, runner, CPU, values per metric). A record, not a gate, until the metric's phase.                                                                                                                                        |
| `compare-perf.ts`    | `bun perf/compare-perf.ts --baseline perf/baseline.json --current perf/results --max-regression 0.15`. Exit 1 on a gating budget breach or a >15% p95 regression of a gating metric; warns for the rest.                                                              |
| `record-baseline.ts` | `bun perf/record-baseline.ts` rewrites `baseline.json` from `perf/results`.                                                                                                                                                                                           |
| `check-bundle.ts`    | `bun perf/check-bundle.ts [--record]`: gzip of the `@bmesh/core` / `@bmesh/react` dist entries vs `bundle-baseline.json` (core +15%, react +10%; T-BN-07).                                                                                                            |

## Harness mapping

| Harness (not owned here)                  | Command                                      | Results in `perf/results/`               | Metric ids                                                                                           |
| ----------------------------------------- | -------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `packages/core/bench`                     | `bun run bench`                              | `core-bench.json`                        | PF-BURST                                                                                             |
| `packages/react/src/__perf__` (happy-dom) | `bun run test:perf:commits`                  | `commit-counts.json`                     | PF-COMMITS, PF-FOCUS, PF-SELECT, PF-HSCROLL                                                          |
| `perf/browser` (Playwright, CDP 4x)       | `PERF_HOSTS=bmesh bun run test:perf:browser` | `browser-bmesh.json`                     | PF-SCROLL, PF-HSCROLL, PF-COMMITS, PF-DOM, PF-FOCUS, PF-SELECT, PF-GROUP, PF-PATCH, PF-MOUNT, PF-MEM |
| `perf/check-bundle.ts`                    | `bun perf/check-bundle.ts`                   | `bundle-gzip.json`                       | PF-BUNDLE                                                                                            |
| `apps/examples/tests/perf` (Playwright)   | `bunx playwright test --grep "@perf fetch"`  | `fetch-session.json`, `fetch-query.json` | PF-FETCH-0, PF-FETCH-DUP, PF-FETCH-QUERY (T-PF-10 on the `perf-finance-split` fixture)                 |

The harness currently drives 100k flat synthetic rows with a zero-latency adapter, not the §10.1
`perf-finance-split` fixture (`apps/examples/src/examples/perf-finance-split.tsx`, smoke-tested by
`apps/examples/tests/perf-finance-split.spec.ts`); numbers are comparable run to run, not yet to the
final budgets' workload. Some budgets measure more than the harness does (for example scripting ms for
focus and selection); the baseline records the closest available value and `budgets.ts` keeps the
full budget.

## Changing a gate or the baseline

- A metric becomes a gate in its phase by setting `gating: true` in `budgets.ts` in that phase's PR.
- Baseline updates are explicit PRs touching only `perf/baseline.json`, with the run artifact
  attached (§10.5(4)): run the three harness commands, then `bun perf/record-baseline.ts`.
- `PF-MOUNT` was above 60 ms at 4x throttle in the P0 baseline, so its budget is reopened with the
  council (D-31) rather than relaxed here.

CI: `.github/workflows/perf.yml` (non-gating except the bundle check).
