# Fetch determinism and a reversible grid lifecycle keyed by `gridKey`

Status: Accepted (2026-12-21). Supersedes ADR-0002's "Adapter swap: construction-only". Source: the master plan D-3, D-4, §7.6, INV-1, INV-2, INV-13.

The owner's first pain with the DevExtreme grid is refreshes nobody asked for. an earlier state of bmesh had the same class of bug: `useGridApi` destroyed and rebuilt the whole grid whenever the identity of `adapter`, `getRowId`, `columns` or `initialState` changed. An inline `columns={[...]}` array rebuilt on every render until React aborted with "Maximum update depth exceeded". Under `<StrictMode>`, the effect cleanup destroyed the api and the re-mount then started the destroyed api. Two decisions fix the class rather than the instances.

## Decision 1 (D-3): fetch determinism is an invariant

A grid issues an adapter request only for a reason in the closed `FetchReason` union (master plan §7.4: `initial`, `query-changed`, `window`, `group-expand`, `group-window`, `row-children`, `refresh`, `invalidate`, `stale-revalidate`, `apply-pending`, `retry`, `adapter-swap`, `aux`). Prop, callback, renderer, formatter or column-object identity changes, parent re-renders, view-only column changes (width, order, pin, hide), density, locale, messages, selection, focus and container resize (beyond newly exposed blocks) never fetch row or group data and never rebuild the grid. Every request emits diagnostics with its reason. Dev builds warn on duplicate fetches, adapter churn (more than one swap per second), rebuilds within 1 s of creation and no-op `query-changed` fetches. The `diagnostics` module (P0 stream b) carries the reasons and the warnings. The fetch-determinism tests (`T-FD-*`) enforce the invariant.

## Decision 2 (D-4): lifecycle key is `gridKey`; an adapter change is an in-place swap

**Core.** `GridApi` gains `LifecycleApi` (`packages/core/src/lifecycle/lifecycle.ts`):

- `status`: `created | running | stopped | destroyed`.
- `start()` / `stop()`: idempotent and re-entrant (the status flips before any side effect). `stop()` aborts in-flight requests (row ranges and group children), cancels frames and timers, detaches the live subscription and drops queued live patches. It keeps state and cache; a later `start()` issues the initial fetch only when nothing is cached for the current query.
- A `created` or `stopped` grid accepts every state getter and setter without fetching. Adapter-bound methods (`refetch`, `invalidate`, `exportData`) return `err({ kind: "lifecycle" })`.
- `destroy()`: terminal. Every result-returning method then returns `err({ kind: "lifecycle" })`; nothing throws; 0 listeners, 0 timers and 0 in-flight requests remain (INV-13).
- `setAdapter(adapter)`: an in-place swap. It first re-validates the current view state against the new schema and capabilities (column normalisation, query references, grouping, aggregations, column filters) and returns `validation` without touching anything if they are incompatible. On success it aborts in flight, clears the cache and selection, keeps column/view state and expansion, scrolls to the top and issues one fetch (`adapter-swap`) when running.

Construction is side-effect free when `enabled: false`. `createGrid` keeps auto-starting by default (`enabled` defaults to `true`) for backward compatibility with existing callers and tests. `useGridApi` always constructs with `enabled: false`.

**React.** `useGridApi` rebuilds only when `gridKey` changes (default: one grid per mount). The api is constructed during render (side-effect free), `start()` runs in a layout effect and `stop()` in its cleanup. `destroy()` is deferred by a microtask and skipped if the effect re-mounted first, so StrictMode mount → unmount → mount issues exactly one request. Option classes:

| Class                   | Options                                                              | Rule                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Lifecycle key           | `gridKey`                                                            | A change destroys and recreates the grid.                                                                               |
| Read once per `gridKey` | `initialState` (later `initialViewState`), construction scalars      | A later change is ignored with a dev warning (`option-ignored`).                                                        |
| Latest-ref              | `columns` (applied in place by `setColumnOverlays`), `getRowId`      | Identity never rebuilds or fetches. A `getRowId` change after start is ignored with a dev warning (`getRowId-changed`). |
| Controlled              | `adapter` (by identity → `setAdapter`), `enabled` (→ `start`/`stop`) | Applied in place.                                                                                                       |

## Considered Options

- **`gridKey ?? adapter` as the rebuild key** (council dissent, later withdrawn): rejected. An adapter built inline would rebuild the whole grid on every render, which is the DevExtreme reload class again. The safety argument (a different adapter may have a different schema) is met by re-normalising inside `setAdapter` and failing with `validation`.
- **Best-effort memoisation in the app** (deep-equal columns, ref getters, echo suppression; the DevExtreme status quo): rejected. Every app has to get it right, and nothing makes a fetch explainable.
- **Keep "adapter swap: construction-only" (ADR-0002)**: rejected. It forces a destroy-and-rebuild that loses view state and costs more than one fetch.
- **Make `createGrid` side-effect free by default** (`enabled` defaulting to `false`): deferred. It would break every existing caller and test that relies on auto-start. The opt-in `enabled: false` gives the same guarantee to the React shell today.

## Consequences

- **Breaking (React):** changing the identity of `adapter`, `getRowId`, `columns` or `initialState` no longer creates a new `GridApi`. Apps that relied on that to "reset" a grid pass a new `gridKey` instead.
- `GridApi` adds `stop`, `setAdapter` and `status`. `refetch`, `invalidate` and `exportData` on a grid that is not running now return `lifecycle` instead of silently doing nothing.
- A response that arrives after its request was aborted (stop, swap, supersession) is never applied, and it never evicts the in-flight entry of a newer request for the same range.
- Live patches that arrive while a grid is stopped are lost (the subscription is detached). Revalidation on restart is the `stale-revalidate` work of a later phase.
- The dev warnings are `console.warn` for now. They move onto the diagnostics stream (`subscribeWarnings`) when P0 stream b lands.

## Note, 2026-12-28: a swap drops what the new adapter cannot have

`setAdapter` no longer refuses an adapter for the query of the grid. A sort, filter, group, aggregation, search or slot of the user (`user`, `quick:*`) that does not fit the new schema or its capabilities is left out of the one request of the swap and named by `events.warning`; `sortChange`, `groupByChange` and `aggregationsChange` follow. It still returns `validation`, and touches nothing, when the columns of the grid do not fit the new schema, when the adapter cannot have its computed columns, and when it cannot have a restriction of the app: `params`, or a slot that is not the user's, such as `scope`. Rows that the app rules out must not appear because a filter was dropped.

## Note, 2026-12-28: one rule for a feature that is off

Six answers had grown for a method of an option that a grid was made without: an error result, a warning, an empty value, a throw, a method or event that was absent, and an option that was dropped in silence. Now there is one. A command returns a `validation` error whose text names the option and `useGridApi` or `createGrid`, and changes nothing. A reader returns `undefined` or nothing, never a value that an app could save over a real one. Nothing throws, and no method or event is absent, so no caller has to test for one. `highlight` with `ttlMs` still gives the rows the class, and returns the error for the part that it cannot do.

Where the result is seldom read (the selection setters, `markStale`, `ttlMs`, the readers that used to warn or throw), the console also says it once per grid and option. `copyCells` is there without a copier and marks itself (`_isOff`): Ctrl+C then copies the text on screen, as before.

## Note, 2026-12-28: each option has a class

An option of `useGridApi` recreates the grid (`gridKey`), follows its prop, or is read once. `locale`, `messages`, `pinnedTop`, `pinnedBottom`, `rowClassName`, `rowClassRules` and `rowStyle` moved from read once to followed, without a read: they are compared by content, functions by identity, with what the prop said last. Every read-once option says in development when it changes; before, a third of them were ignored in silence. A test types a record by the option names, so a new option does not compile until it has a class.

## Note, 2026-12-28: an inline option starts no circle

A change that an option written inline has on each render, a new function or instance, must not make a page render for ever. Row rules and pinned rows that differ in nothing else are written into the snapshot and only the rows hear of it: no publication. A change of content is always published. Columns are read from the published layout, so new functions of theirs are published, at most three times in a task. A page that hears of the grid in another task cannot be told from one that renders for a reason of its own; development names it (`columns-churn`).

Every check for development reads `process.env.NODE_ENV` inside `try` and does not ask for `process` first. A dev server such as Vite puts the value in place and defines no `process`, so the check of before was never true there. A helper function would leave the warning texts in a production build, so each check stands in its place.
