# State & selection contract for partial apply, selection scope, and lifecycle

Status: "All-matching selection scope" and "Selection lifecycle" are superseded by [ADR-0018](0018-scoped-selection-policies-and-range-resolution.md) (2026-12-22). The partial-apply rules stand.

`GridState` persistence, URL sync, and the selection model share three public contracts that must be settled once because they are breaking to change after the first published tag. (1) **Partial `applyState`** takes a derived `ClearableGridStatePatch<TRow>` — _not_ the versioned `PersistedGridState` union — under a single key-presence clearing rule, with an `onUnknownRef` field-class split that never silently broadens a financial dataset. (2) The **all-matching selection** stores a filter-only `AllMatchingScope<TRow> = { filter? }` (never a range-bearing `Query`), and membership/count is computed by pure core helpers that are precision-aware and defined over data rows only. (3) The **selection lifecycle** prunes deleted ids, auto-clears stale all-matching scopes on a view-query change, validates all-matching filter equality at every ingress, and tags every `selectionChange` with its source.

These are recorded together because they are one coherent state/selection surface that Phases 12 (select-all), 13 (live updates), and 14 (state/URL) all build on. The render-side concerns (the imperative class/style composer, highlight rendering) are deliberately **not** here — see ADR-0014.

## Partial apply

- `applyState` is overloaded: `applyState(state: PersistedGridState<TRow>)` is a total replacement (absent key resets to default); `applyState(patch: ClearableGridStatePatch<TRow>, { partial: true })` is a partial merge.
- `ClearableGridStatePatch<TRow>` is a **derived mapped type** — `version` omitted (a patch is not persisted state), every field optional **and** `| undefined`-able (`{ [K in keyof Fields]?: Fields[K] | undefined }`, recursively for `columns`). It is derived, not hand-duplicated, so it never drifts from `GridState` across versions. The `| undefined` is required because under `exactOptionalPropertyTypes` a plain `Partial<T>` cannot carry an explicit-`undefined` clear.
- **Single key-presence rule** for partial mode: a key present (including `undefined`) clears the field to its default; an absent key leaves it untouched. The per-field defaults are the Clearing Table in the design spec (`docs/plans/2026-06-02-phases-10-22-design.md` §3 T0.1). Per-key clearing of a single `columns.widths`/`columns.pinned` entry is deferred — current code only merges per-key.
- **`onUnknownRef: 'error' | 'drop'`.** `'error'` hard-rejects any unknown column/field ref (today's behavior). Under `'drop'`, unknown `sort` / `groupBy` / `aggregations` refs are individually dropped (presentation only), but an unknown `filter` / `columnFilter` ref **rejects the whole apply** — a single policy, no sub-predicate surgery — because removing a predicate silently widens the visible dataset.

## All-matching selection scope

- The all-matching `Selection` variant stores `scope: AllMatchingScope<TRow> = { filter?: FilterExpr<TRow> }` (programmatic AND column filters pre-merged), **not** a `Query<TRow>`. A `Query`'s required `range` is meaningless for "all matching" and leaked into selection equality via query canonicalization. `buildAllMatchingScope(grid)` produces it.
- Pure core helpers: `isRowSelected(selection, rowId)` and `getSelectedRowCount(selection, totalCount, precision) → { count, precision }`. The count is precision-aware (`exact` → `totalCount − excluded`; `approximate`; `none` → `undefined`). `isRowSelected` is defined over **data-row ids only** — synthetic group/detail/pinned ids are never selected; call sites enforce this using the render-row kind rather than threading a kind parameter into the pure helper.

## Selection lifecycle

- On a `row-delete` patch, prune the id from both `explicit.rowIds` and all-matching `excludedRowIds`. **Delete/reinsert differs by kind:** an explicit-selected row reinserted with the same id is unselected; an all-matching row reinserted with the same id is selected if it matches `scope.filter` (it re-enters the matched set and is no longer excluded).
- On a view-query change (filter / columnFilters), auto-clear an all-matching selection (keep explicit).
- **Filter equality at every ingress:** an all-matching selection is accepted only when its `scope.filter` canonically equals the effective active filter — enforced at `initialState`, full and partial `applyState`, and `setSelection`. On mismatch: `setSelection` returns a `validation` `GridError`; a state/URL restore auto-clears. This stops counts and bulk actions from targeting a different dataset than the one on screen.
- `selectionChange.source` is `'api' | 'state' | 'patch' | 'view-change'` (extends the prior `'api' | 'state'`), so the debounced announcer and the select-all banner can distinguish a user action from an auto-prune or auto-clear.

## Considered Options

- **Reuse `Partial<PersistedGridState>` for partial apply** — rejected; it carries a meaningless `version`, and under `exactOptionalPropertyTypes` it cannot express an explicit-`undefined` clear.
- **Hand-written `GridStatePatch` type** — rejected; a parallel type drifts from `GridState` every version bump. A derived mapped type stays in sync for free.
- **Drop a single predicate from an unknown filter ref** — rejected; silently broadening a financial dataset is the dangerous failure. Reject the whole apply instead.
- **Keep storing a full `Query` in the all-matching selection** — rejected; the range term corrupts equality and bulk-action targeting.
- **Add a row-kind parameter to `isRowSelected`** — rejected as premature; the projection already carries kind, so the precondition lives at the few call sites.

## Consequences

- `applyState` gains the overload + derived patch type; `useUrlState` (Phase 14) can express both "clear the filter" and "leave sort alone".
- The selection model becomes correct under live structural patches and stale shared URLs — a data-integrity requirement for bulk actions in a finance product.
- Phases 12/13/14 reference these helpers and rules rather than re-deriving them per call site.

## Note, 2026-12-28

Only version 3 of `GridState` is read. `GridStateV1`, `GridStateV2`, `migrateGridState` and the selection forms from before the scoped model (`kind: "explicit" | "all-matching"`) are removed; a state of another version is refused with a reason. A state without a version is read as version 3.

## Note, 2026-12-28: a filter is dropped like any other clause

This replaces the policy of `onUnknownRef` above. A state is checked against the fields, `groupable` and the capabilities before anything is sent. What does not fit is left out, a filter too, and each clause is named by `events.warning` (the console, while nobody listens): that is the default for `applyState`, and what `initialState` does. `onUnknownRef: "error"` returns `validation` for anything that does not fit and leaves the grid as it is.

The old rule refused the whole state for one filter, because fewer predicates show more rows. The rows may still not grow in silence: the clause is named, and of a restored select-all only the ticked rows stay. The filter of `setFilter` is one clause, and so is each slot. No part of one is taken out, since the rest would say something that nobody asked for.

## Note, 2026-12-28: a grid may start with a part of a state

`initialState` takes any part of a state, without a `version` (`InitialGridState`), also a part of its `columns`. What it does not say is as in a grid without it: a column that its definition hides stays hidden unless `order` or `hidden` of the state names it. `getState()` still gives the whole state with its version, and `applyState` without `partial` still takes a whole one.
