# Bundle cost at v2: what the PF-BUNDLE breach actually measures

Status: measurement and recommendation only. No budget number and no `perf/bundle-baseline.json`
value was changed; the owner decides those.

## Why this exists

`perf/check-bundle.ts` (PF-BUNDLE, R-NFR-07) fails: `@bmesh/core` 103.7 KB gzip against a 40.5 KB P0
baseline (limit +15% = 46.6 KB), `@bmesh/react` 63.2 KB against 30.8 KB (limit +10% = 33.9 KB).
That check gzips the **unminified dist entry plus every chunk it imports**, so it prices every
export and every comment. R-NFR-07 says "gzip, `size-limit` in CI", which is a consumer-bundle
measurement. This note measures what a consumer pays and compares it with P0.

## Method

`perf/consumer-bundle.ts` (`bun perf/consumer-bundle.ts [--root <checkout>] [--breakdown [--by-file]]`):

- `Bun.build`, `minify: true`, `NODE_ENV=production`, `react` and `react-dom` external, tree-shaking on.
- `@bmesh/core` and `@bmesh/react` resolve through a scratch `node_modules` of junctions to the
  workspace packages, so resolution goes through each package's `exports` to the built `dist`,
  with `sideEffects` honoured, as for an installed consumer.
- Scenarios: **(a)** typical: `createGrid`, `InMemoryAdapter`, `BMesh`, `useGridApi`, one grid
  rendered. **(b)** core-only: `createGrid` + `InMemoryAdapter`. **(c)** full namespaces:
  `export * from "@bmesh/core"` and `export * from "@bmesh/react"` (react's includes the core it
  pulls in).
- gzip is level 9, brotli quality 11. The per-module breakdown bundles the **source** (the dist is
  one flat file, so its metafile has no module information) and so skips the React Compiler pass.
- P0 (`7621563`) and pre-P1 (`bf9d10e`) were built in a temporary `git worktree` under `%TEMP%`
  (removed afterwards) and measured with the same script. The P0 full-dist numbers reproduce
  `bundle-baseline.json` exactly (40524 / 30786 B), so the two checkouts are comparable.
- Cross-check: the same scenarios with rolldown 1.0.1 (a transitive dependency of tsdown, not
  committed as a dependency) to separate bundler effects from package effects.

## Results

Minified KB / gzip KB / brotli KB, Bun bundler.

| Scenario | P0 `7621563` | pre-P1 `bf9d10e` | now (`925c4d3`) | now / P0 (gzip) |
|---|---|---|---|---|
| (a) typical, core + react | 133.9 / 39.7 / 35.2 | 156.7 / 47.3 / 41.7 | 253.3 / 79.9 / 69.5 | 2.01x |
| (b) core-only | 78.7 / 23.3 / 20.8 | 95.9 / 28.7 / 25.5 | 137.0 / 42.9 / 38.0 | 1.84x |
| (c) `import * as core` | 85.2 / 25.3 / 22.7 | 102.8 / 31.0 / 27.5 | 187.1 / 60.2 / 52.9 | 2.38x |
| (c) `import * as react` (+core) | 134.8 / 40.6 / 35.7 | 158.1 / 48.4 / 42.3 | 249.4 / 79.1 / 68.3 | 1.95x |
| Current gate, core (unminified dist, gzip) | 40.5 | 50.1 | 103.7 | 2.56x |
| Current gate, react (unminified dist, gzip) | 30.8 | 35.4 | 63.2 | 2.05x |

Rolldown cross-check, gzip KB: (a) 38.2 / 45.6 / 74.8, (b) 21.5 / 26.7 / 37.7, (c) core
24.3 / 29.7 / 58.4, (c) react 39.4 / 46.9 / 74.4 (P0 / pre-P1 / now). Same growth shape; Bun is
about 5 KB gzip heavier on (b) because it keeps top-level initialisers (`Object.freeze`,
`new Set`, `Object.keys`) that rolldown drops.

## Findings

1. **The breach is not a measurement artifact.** Minification and comment removal shrink every
   checkout by a similar factor, so the growth ratio barely moves: core 2.56x on the gate versus
   2.38x (full namespace) and 1.84x (core-only consumer); react 2.05x versus 1.95x and 2.01x for
   a typical consumer. Switching the metric lowers the absolute numbers, not the verdict.
2. **Unused-by-grid core modules are cheap to a consumer because tree-shaking already removes
   them.** The full core namespace is 60.2 KB gzip, the core-only consumer 42.9 KB. The 17.3 KB
   difference is what (b) never ships: `group-tree/group-tree.ts` 12.6 KB min,
   `selection/sel.ts` 10.0, `view-state/view-token.ts` 6.9, `fetch/block-cache.ts` 5.4,
   `i18n/messages.ts` 3.2, `geometry/geometry-host.ts` 2.7, `grid/state-codec.ts` 2.7,
   `fetch/request-scheduler.ts` 2.3, `view/density.ts` 2.3, `store/row-state.ts` 2.2,
   `editing/edit-seams.ts` 2.2, `values/money.ts` 1.5 (61.5 KB min total). Moving them to subpath
   exports or another package would not change (a) or (b); it would only shrink (c) and the
   unminified gate.
3. **The real growth is in code `createGrid` and `<BMesh>` reach.** Core-only consumer: 23.3 to
   42.9 KB gzip (+19.6 KB). Minified source, new in core since P0 and reachable from `createGrid`:
   `query/` 12.9 KB (query controller, apply-state), `view-state/` 9.7, `virtualizer/` 8.4,
   `projection/` 7.0, `fetch/` 6.9, `values/` 6.6, `store/` 5.2, `live/` 4.3, `group-tree/` legacy
   tree 3.6. `grid/` itself fell from about 61 to 31 KB because P0's `grid/` was decomposed into
   these, so per-directory deltas must be read as a net of +58 KB min, not per directory.
   React side (a): `components/` 31.3 to 42.9 KB min, `interactions/` 11.6 to 32.3 (the largest
   single react growth, +20.7), `hooks/` 1.6 to 7.5.
4. **Top five contributors to growth (minified source KB, (a) scenario, net since P0):**
   `react/interactions` +20.7, `core/query` +12.9, `react/components` +11.6, `core/view-state`
   +9.7, `core/virtualizer` +8.4.
5. **`sideEffects`.** `@bmesh/core` sets `"sideEffects": false` and it is effective: rolldown
   reduces a bare `import "@bmesh/core"` to 0 B and a single `import { ok }` to 252 B gzip, so core
   has no blocking top-level effects. `@bmesh/react` sets `["./dist/styles.css"]` (correct: only
   the stylesheet has effects) and a bare import also drops to 0 B, **but tree-shaking inside
   react is blocked**: importing only `useGridApi` ships 68.8 KB gzip now (19.3 KB at P0, 32.6 KB
   pre-P1), the whole package. Cause, in `packages/react/dist/index.js`: top-level calls the
   bundler must assume impure, namely `createContext(...)` (6 sites), `memo(...)` (6 sites),
   `Object.assign(BMeshOnePiece, BMeshParts)` for `BMesh`, and six `XImpl.displayName = "X"`
   assignments (`bands.tsx`, `body-rows.tsx` x2, `custom-cell.tsx`, `retained-rows.tsx`,
   `virtual-row.tsx`). Each retains its component and everything it references.
   Experiment on a copy of the dist (not committed): adding `/*#__PURE__*/` to those calls and
   dropping the `displayName` lines takes the single-hook import from 68.8 KB to 2.1 KB gzip in
   rolldown, with (a) and (c) unchanged (they use everything). No `export *` of mutable objects
   and no classes with static initialisers were found in either dist.
6. **No tree-shaking fix was committed.** The change touches about ten source files, alters where
   `displayName` lives (the perf profiler in `src/__perf__/test-profiler.ts` reads it), has to
   survive the React Compiler pass, and moves no PF-BUNDLE number. It only helps consumers that
   import a subset of react (hooks without `<BMesh>`). It is worth doing as its own change.

## Recommendation: option (iii), a combination

- **Adopt the consumer measurement for the gate, as R-NFR-07's wording says.** Gate (b) for core
  and (a) for react (or core + react combined), minified and gzipped, via `size-limit` or this
  script. Keep the unminified full-dist figure as a non-gating "export surface" number. That is
  option (i) without the re-baseline illusion.
- **But do not treat (i) as clearing the breach.** Re-baselined from P0 on the consumer
  measurement, the limits would be about 26.8 KB for (b) (23.3 x 1.15) and about 43.7 KB for (a)
  (39.7 x 1.10). Now is 42.9 and 79.9: still +84% and +101%. The breach is genuine growth in the
  grid runtime that every consumer ships (query, view-state, virtualizer, projection, fetch,
  react interactions), not in the unused v2 modules.
- **Option (ii) alone would not help either.** Subpath exports for selection algebra, group
  tree, block cache, scheduler, money and view token would save at most 17.3 KB gzip on (c) and 0
  on (a) and (b), because those are already tree-shaken out.
- **The owner decision is therefore a budget decision**: either accept a larger multiple of P0 for
  v2 (reference points, gzip KB (b)/(a): P0 23.3/39.7, pre-P1 28.7/47.3, now 42.9/79.9) or fund
  size work inside the runtime (start with `react/interactions`, `core/query`,
  `core/view-state`). Separately, land the react pure-annotation fix to restore subset
  tree-shaking.

## Update 2026-12-22: pure annotations landed

The finding-5 fix is in. The canary went from 81.5 to 46.3 KB gzip; (a) 87.7 and (b) 49.2 KB are
unchanged. It does not reach the 5 KB cap, so PF-BUNDLE-CANARY stays non-gating. What remains is the
`@bmesh/core` runtime that `useGridApi` reaches through `createGrid` (grid, query, fetch, view state,
in-memory adapter helpers). With `@bmesh/core` external the React share is 3.4 KB gzip. The 2.1 KB
of finding 5 cannot be reproduced with core bundled, and (b) alone is 49.2 KB, so no change in the
React package can meet the cap as measured. That needs an owner or council decision.

## Reproduce

```
bun run build:packages
bun perf/consumer-bundle.ts                      # sizes for this checkout
bun perf/consumer-bundle.ts --breakdown --by-file  # per-source-file minified KB
bun perf/consumer-bundle.ts --root <other checkout> --json out.json
```
