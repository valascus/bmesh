# View state: the saved-view subset of GridState

Amends ADR-0011 (numbered 0023 as assigned to D-15 in the finance workspace master plan). A _view_ is what a user saves, names and shares: how a grid is laid out and which slice of the data it shows. other-grid already has this (`ItemsViewSnapshot`, `DEFAULT_ITEMS_VIEW_SNAPSHOT`, and `useItemsViewState`'s `snapshot` / `applySnapshot` / `reset`), and the finance workspace master plan (D-15, §7.13) puts the view model, codec and change stream in core and leaves storage, names and sharing UI to the app. `GridState` (ADR-0011) is the wrong unit for this: it also carries session state (selection, expansion) and the app-scoped programmatic `filter`, so persisting it as a "view" would restore things a view must not own. This ADR records the first, strict subset of §7.13 that bmesh ships now.

## Decision

- **Type.** `ViewState` (`packages/core/src/view-state/view-state.ts`) is `{ version: 1, columns: { order, widths, hidden, pinned }, sort: { columnId, direction }[], groupBy: { columnId }[], filters: Record<columnId, ColumnFilterModel> }`. `columns.order` is the full order including hidden columns; `filters` is exactly `GridState.columnFilters`. Facets are named by `ViewFacet = "order" | "widths" | "hidden" | "pinned" | "sort" | "groupBy" | "filters"`.
- **Pure helpers.** `diffViewState(a, b, { ignore? })` returns the facets that differ (object key order irrelevant; `hidden` compares as a set; `order`/`sort`/`groupBy` are ordered). `encodeViewState` is versioned JSON with a canonical key order. `decodeViewState(raw)` never throws, returns `AdapterResult<{ state, droppedKeys }>`, fills missing facets with empty values, and drops-and-reports unknown top-level keys (other-grid's `density`, `quickFilterValues`) instead of failing.
- **GridApi (additive).** `getViewState()`, `getDefaultViewState()` (derived from the current columns via `getDefaultState()`, not a constant), `applyViewState(state, { onUnknownRef?: "error" | "report" })`, `resetViewState()` (= apply the default) and `subscribeViewState(listener)` with `{ facets, origin: "user" | "api" }`.
- **Semantics.**
  - `applyViewState` is a thin lens over **one** `applyState(patch, { partial: true })` whose patch carries only the changed facets, so a sort + filters + groupBy change is one store update and at most one query-changed fetch; column-only facets never fetch (INV-11); the grid is never rebuilt.
  - If `diffViewState(current, next)` is empty, `applyState` is not called at all: zero fetches, zero snapshot publications. `apply(getViewState())` is therefore free.
  - Unknown column refs are collected across **all** facets before anything is applied. `"report"` (default) drops them, applies the rest and returns `dropped: DroppedRef[]`; a dropped filter is flagged `widensResult: true` because it widens the result. `"error"` returns a `validation` error and changes nothing. Columns missing from `order` are appended in column order.
  - `getViewState()` is referentially stable until a view facet changes, so it is a valid `useSyncExternalStore` snapshot. `subscribeViewState` derives its notifications from store publications and fires once per effective view change; never on scroll, selection, focus or data. `origin` is `"api"` for `applyViewState`/`resetViewState`, `"user"` for every other writer (the UI's individual setters).
- **Exclusions.** The programmatic `filter` (app scope), aggregations, selection, `expandedGroups`, `expandedDetail`, scroll and focus are session/app state, not view state; applying a view never touches them. (ADR-0011's lifecycle rules still apply as consequences of a view change: a groupBy change resets group expansion; a filter change auto-clears an all-matching selection.)
- **Density is deferred to D-26.** bmesh has no runtime row-height setter yet (`rowHeight` is a create-time option), and a snapshot must not claim a state the grid cannot render. `density` joins `ViewState` (as an optional facet) together with `api.setDensity`.
- **React.** `useViewState(api)` returns `{ viewState, defaultViewState, isDirty, apply, reset }` over `useSyncExternalStore(api.subscribeViewState, api.getViewState)`; `isDirty` is `diffViewState(viewState, defaultViewState).length > 0`.

## Considered Options

- **Persist `GridState` / `serializeState` output as the view** — rejected; it carries selection, expansion and the app-scoped programmatic filter, so restoring a view would clobber session state.
- **Implement `applyViewState` with the individual setters** — rejected; sort, groupBy and filters would each publish and could each fetch. One partial `applyState` keeps it atomic.
- **Reuse `applyState`'s `onUnknownRef: "drop"`** — rejected; it rejects the whole apply on an unknown filter ref and silently drops the rest. A view restore needs a full report (including filters, flagged as widening) so the app can tell the user what changed.
- **Ship the full §7.13 shape now** (labels, computed columns, expansion defaults, filter slots, density, view token) — deferred; each depends on a feature bmesh does not have yet. Adding them later is additive within `version: 1`, or a version bump handled by `decodeViewState`.

## Consequences

- Apps get other-grid's saved-view workflow (snapshot, apply, reset, dirty marker) on top of bmesh without touching session state, and a reset is a single update.
- `GridApi`, `GridState` and `RenderContext` stay backwards compatible; the change is additive.
- The view token, page-level view strings and the `ViewStorage` seam (D-15) build on `encodeViewState`/`decodeViewState` and `subscribeViewState` rather than on `GridState`.

## Amendment 2026-12-22: views are opt-in

Council v2-budgets, round 5 (unanimous), approved by the owner. `createGrid({ viewState: viewState({ initial }) })`, and the same
option of `useGridApi`; `initialViewState` is gone. A grid without the option does not bundle the view code (2.5 KB gzip).

- Without it `applyViewState` and `resetViewState` return a `validation` error; `getViewState`, `getDefaultViewState`,
  `subscribeViewState` and `useViewState` throw `GridConfigError`, in production too. They cannot return an error, and an
  empty view could be saved over a real one.
- `initial` is applied by core before `start()`, so it is in the first request. A rejected view, or one that names unknown
  columns, is reported with `console.error` in every build: nobody can listen to the grid at that moment, and the user sees
  other rows than they saved.
- `useGridApi` reads the option once per `gridKey` and compares `initial` by content: an inline `viewState({ initial })` costs
  nothing, and a view that changes later is ignored with the development warning `option-ignored:viewState`.
- It does not make a page that uses views smaller. The size of such a page is measured on its own (`p-product-page`).

## Amendment 2026-12-23: the whole view, in one step

Stream (a) of phase P8. This replaces the "first, strict subset" above.

- **Facets.** `expansionDefaults`, `filterSlots` (`user` and `quick:*`, but for slots set with `persist: false`),
  `computedColumns` and `density` are read and applied. `labels` stays app data: the `columns` option is the only writer of a
  header, so the facet is listed in `ignored`.
- **A facet that is left out** is as the grid was created. `getViewState` leaves it out then, and `applyViewState` gives it its
  default back, so a view does not depend on the one before it.
- **One step.** Everything is checked first. Computed columns are put in the schema, because the sort and filters of the view may
  name them, and are taken back when the view is refused. Then one `applyState` inside one store batch (`GridStore.batch`) writes
  the rest: at most one request and one publication.
- **The result** is `{ applied, dropped, ignored }`, also as the event `viewApplied`. The event belongs to the option, so a grid
  without views has no channel for it. A filter that is dropped, for whatever reason, has `widensResult: true` (INV-5).
- **The dirty marker** compares with `applied`. `diffViewState` compares filter values as text and ticked values without order.
- **`"auto"` widths** are kept in `GridState`. The option measures them (`GridContext.autoWidth`), once, from text. A grid
  without the option shows its default width.
- **System columns** are no part of a view, by the rule of `linkColumns`, and stay where they are when a view is applied.
- **Versions.** `decodeViewState` migrates step by step. Version 0 is the view part of a saved `GridState`; the current one stays 1,
  because everything added since is optional.
- **Storage.** `createLocalStorageViewStorage` and `usePersistedViewState` are imports of their own in `@bmesh/react`. `initial`
  may be a function, so `viewState({ initial: storage.load })` reads once for each grid and before its first request.

## Amendment 2026-12-23, second: what the review found

- **Whatever a view loses is reported**, a filter always with `widensResult: true`: also keys that no view has, values that do not
  fit the type of their column, empty values, and sizes or lists beyond a limit.
- **A query is checked before anything is written.** `QueryController.prepare` makes its key, so a query without one is refused
  there, for `applyState`, `setAdapter` and the setters alike.
- **One rule for the selection.** Every commit gives the selection the same `QueryCommit`, whoever made it.
- **What is stored is what the user made.** Core knows for each view that came about without the user which one to store instead
  (`viewToStore`): after a view that lost a part, and after the columns of another adapter (`origin: "columns"`). A view that the app
  applies whole is stored, since choosing a view is an act of the user.
- **`"auto"` widths have an epoch.** The layout is remembered until the epoch is another one, so a grid with views computes no more
  layouts than one without.
- **A sort names a field first**, then a column id, as a filter does.
