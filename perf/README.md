# Perf contract

The performance contract as code: `docs/plans/v2-remaining-work.md`, section 4. The measuring
harness is the existing one; this directory adds the contract layer
on top and only reads the harness output.

| File                 | Role                                                                                                                                                                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `budgets.ts`         | §10.2 as data: metric id, limits, measuring test IDs, owning gate phase (§10.5(2)), `gating`. `PF-BUNDLE` (consumer bundle, never off) and the `PF-MOUNT` regression gate gate now; `PF-FETCH-0`, `PF-FETCH-DUP`, `PF-FETCH-QUERY` and `PF-BURST` from P1. `exact` pins deterministic counts (any deviation, up or down, fails). |
| `metrics.ts`         | Maps harness outputs in a results dir onto the metric ids (`PF-SCROLL`, `PF-MOUNT`, `PF-BURST`, ...). Unmapped ones are `not-measured-yet` with the phase that adds them.                                                                                                                                                        |
| `baseline.json`      | Committed record of today's code (commit SHA, runner, CPU, values per metric). A record, not a gate, until the metric's phase.                                                                                                                                                                                                   |
| `compare-perf.ts`    | `bun perf/compare-perf.ts --baseline perf/baseline.json --current perf/results --max-regression 0.15`. Exit 1 on a gating budget breach or a >15% p95 regression of a gating metric; warns for the rest.                                                                                                                         |
| `record-baseline.ts` | `bun perf/record-baseline.ts` rewrites `baseline.json` from `perf/results`.                                                                                                                                                                                                                                                      |
| `consumer-bundle.ts` | `bun perf/consumer-bundle.ts --json perf/results/consumer-bundle.json`: the PF-BUNDLE measurement (a typical, b core-only, e and f canaries); `--record` rewrites `bundle-baseline.json` v2. Caps and the +2% ratchet are enforced by `compare-perf.ts`; per-phase allowances are `bundle-allowances.json`.                      |
| `check-bundle.ts`    | `bun perf/check-bundle.ts`: whole-dist gzip of the `@bmesh/core` / `@bmesh/react` dist entries. **Report only**, never fails.                                                                                                                                                                                                    |

## Harness mapping

| Harness (not owned here)                  | Command                                                                | Results in `perf/results/`               | Metric ids                                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `packages/core/bench`                     | `bun run bench`                                                        | `core-bench.json`                        | PF-BURST                                                                                             |
| `packages/react/src/__perf__` (happy-dom) | `bun run test:perf:commits`                                            | `commit-counts.json`                     | PF-COMMITS, PF-FOCUS, PF-SELECT, PF-HSCROLL                                                          |
| `perf/browser` (Playwright, CDP 4x)       | `PERF_HOSTS=bmesh bun run test:perf:browser`                           | `browser-bmesh.json`                     | PF-SCROLL, PF-HSCROLL, PF-COMMITS, PF-DOM, PF-FOCUS, PF-SELECT, PF-GROUP, PF-PATCH, PF-MOUNT, PF-MEM |
| `perf/browser/editing.perf.spec.ts`       | same command                                                           | `browser-editing.json`                   | PF-TYPE, PF-PASTE                                                                                    |
| `perf/consumer-bundle.ts`                 | `bun perf/consumer-bundle.ts --json perf/results/consumer-bundle.json` | `consumer-bundle.json`                   | PF-BUNDLE, PF-BUNDLE-CANARY (`check-bundle.ts` -> `bundle-gzip.json` is report only)                 |
| `apps/examples/tests/perf` (Playwright)   | `bunx playwright test --grep "@perf fetch"`                            | `fetch-session.json`, `fetch-query.json` | PF-FETCH-0, PF-FETCH-DUP, PF-FETCH-QUERY (T-PF-10 on the `perf-finance-split` fixture)               |

The harness currently drives 100k flat synthetic rows with a zero-latency adapter, not the §10.1
`perf-finance-split` fixture (`apps/examples/src/examples/perf-finance-split.tsx`, smoke-tested by
`apps/examples/tests/perf-finance-split.spec.ts`); numbers are comparable run to run, not yet to the
final budgets' workload. Some budgets measure more than the harness does (for example scripting ms for
focus and selection); the baseline records the closest available value and `budgets.ts` keeps the
full budget.

## Where the time of a full page goes

`node perf/browser/items-trace.mjs --dirs base=<build>,new=<build>,copy=<the first again>` measures the reference page "Items" next to a floor
of the same cells: down, sideways, a tick, select all and the mount, and `--profile down` lists the functions. The builds take turns on
one thread, so it can be used on a computer that is in use. Results: [items-page.md](../docs/benchmarks/items-page.md).

`node perf/browser/mount-trace.mjs --dirs base=<build>,new=<build>,copy=<the first again>` compares only the mount, mount by mount and
unthrottled: a minute gives a standard error of 0.4 ms at 1x. `--page bare` takes the bare grid, `new=<build>?grids=one`
the reference page with one grid, `--throttle 4` the limits' terms, and `--parts <label>` a CPU profile by part (build with `--sourcemap`).

`node perf/browser/editing-trace.mjs --dirs base=<build>,new=<build>,copy=<the first again>` compares a key in a field of a new
item and a paste of 500 rows (PF-TYPE, PF-PASTE), in turns in one browser. Its `task` is all work of the main thread. The
`scriptMs` of the limits is `ScriptDuration`, which leaves out what runs in a microtask: there React draws a paste.
`--profile <label>` lists the functions, and `--items 500` types with that many items.

## The quiet run

The limits of PF-SCROLL, PF-HSCROLL, PF-FOCUS, PF-SELECT, PF-GROUP, PF-PATCH and PF-MOUNT mean something only on a quiet computer
(`quietGate` in `budgets.ts`; council v2-budgets r6 to r8). Without `--quiet` they are reported. With it they bind, and a
limit without a number fails. The 15% regression check of PF-MOUNT binds always.

```sh
node perf/quiet/run.mjs before=<commit> now=HEAD   # again, until it prints the table (exit code 3: not done yet)
bun perf/compare-perf.ts --quiet
```

- **Judged is the last build that is named**, or the one of `--judge`. The table, the messages and each result file name the
  build and its commit, and `compare-perf.ts --quiet` fails when the files in `perf/results` are of two builds.
- The reference build of PF-GROUP (`GROUP_REFERENCE_BUILD`) always takes part.
- It builds in a worktree of its own in the temporary directory, and removes it again. Pages that are built stay in
  `perf/results/quiet/pages`.
- It works for 9 minutes at most and goes on with the same command. `--minutes 0` runs until all is done.
- 5 rounds; `--rounds`, `--group-rounds` and `--scroll-rounds` change that. `--table` shows the rounds so far.
- It notes the load before each run, and names the runs that began above 15%. Cores that need more than 1.5 times as long as
  the median core are left out (`--all-cores` keeps them).
- Another set of builds needs `--fresh`, or `--out` with another directory.

## PF-PATCH

The page sends 1,000 cell patches a second by the clock, one push per frame, through the adapter's `subscribe`: rows in
the viewport in turn, number columns in turn, so nearly every patch of a frame is for another row. Each view has a page of its
own, as PF-SCROLL has: late in the long session of the other scenarios the same stream costs more. After 1 s to warm up,
4 s are traced. `flushMsPerFrame` is the p95 over the frames of all script of the page: the flush, the queue, the flashes,
and the page making the patches. Layout and paint are not in it. The CPU is throttled 4x, as for every timing budget:
that is the reference machine of §10.1. A frame that comes late has more patches to flush, so a busy computer
counts twice; `flushCpuP95Ms` is the same in CPU time, without what other programs take. `reactRenders` is the number of commits
that the profiling build reports for the same stream.

Reported next to it: the stream with `deferredLive({ mode: "apply" })`, the stream in a grouped view (where every push
reads the groups again, answered by the page's adapter in the same thread), and `burstToPaintMs`, 1,000 patches in one
frame up to the paint. `PERF_ONLY=patches` runs the streams alone, in about 20 s.

## Changing a gate or the baseline

- A metric becomes a gate in its phase by setting `gating: true` in `budgets.ts` in that phase's PR.
- Baseline updates are explicit PRs touching only `perf/baseline.json`, with the run artifact
  attached (§10.5(4)): run the three harness commands, then `bun perf/record-baseline.ts`.
- `PF-MOUNT` was above 60 ms at 4x throttle in the P0 baseline. The council set 100 ms, and 60 ms for the first-rows
  commit, on 2026-12-23 (r8, Z2): provisional, and down only.

CI: `.github/workflows/perf.yml` (non-gating except the bundle check).
