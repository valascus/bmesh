# Select-all-across-pages

> Written for the explicit / all-matching model, which [ADR-0018](../adr/0018-scoped-selection-policies-and-range-resolution.md) replaced. The Selection page of the docs site has a migration table.

bmesh ships a Gmail-style "select all across pages" flow: a precision-driven banner, an
all-matching-aware click reducer, and pre-selected rendering of rows scrolled into view. As
with the rest of the grid, the contracts and lifecycle invariants live in `@bmesh/core`,
`@bmesh/react` exposes neutral hooks (and never imports BaseUI), and `@bmesh/base-ui` mounts
the BaseUI-backed default banner. `@bmesh/themes` ships the banner colors. Everything works
headless with zero optional packages.

This feature is governed by [ADR-0011 — State and selection contract](../adr/0011-state-and-selection-contract.md).

## The two selection variants

A `Selection<TRow>` is one of two variants:

- **Explicit** — `{ kind: "explicit", rowIds, ranges?, rowAnchorId? }`. A concrete set of
  row ids (and optional cell ranges).
- **All-matching** — `{ kind: "all-matching", scope, excludedRowIds }`. Every row that matches
  the current view's filter, minus an exclusion set. `scope` is an `AllMatchingScope<TRow> =
  { filter? }` — a **filter-only** matched-set descriptor (never a range-bearing `Query`).

All-matching selection requires the adapter capability `selectAllAcrossPages`. The in-memory
adapter enables it by default.

## The precision-driven banner

`useSelectionBanner(api)` returns a neutral `SelectionBannerContext`. Its copy is driven by the
adapter's `totalCount` precision capability (`TotalCountPrecision = "exact" | "approximate" |
"none"`) via the core `getSelectedRowCount` helper:

| Precision    | `selectAllLabel`            |
| ------------ | --------------------------- |
| `exact`      | `Select all 1000`           |
| `approximate`| `Select all ~1000`          |
| `none`       | `Select all matching rows`  |

The banner is visible when `selectAllAcrossPages` is on and either the selection is already
all-matching, or there is a non-empty loaded explicit selection that does not yet cover the
full matching set (`totalCount > loaded`). When all-matching, the banner offers **Clear
selection** instead.

`SelectionBannerContext` reserves `selectedAggregates?: undefined` — bmesh never computes a
client-side partial sum over a selection (deferred-discipline; aggregates over selections are
out of scope).

### Wiring the default banner

```tsx
import { BMeshSelectAllBanner } from "@bmesh/base-ui";
import { useSelectionBanner } from "@bmesh/react";

const banner = useSelectionBanner(api);
// render above the grid:
<BMeshSelectAllBanner context={banner} />;
```

The banner renders inside the grid/toolbar surface, so it is reachable by the theme's
`:where([data-bmesh-theme=...] .bmesh-select-all-banner)` selectors. Structural layout lives in
`@bmesh/react`'s `styles.css`; colors live in `@bmesh/themes`' `light.css` / `dark.css`.

## The click model

The selection reducer applies these rules (see `@bmesh/react`'s `selection-reducer.ts`):

- **Plain click** demotes any all-matching selection to a single explicit row.
- **Ctrl/Cmd-click** on an all-matching selection toggles the row's membership in
  `excludedRowIds` (stays all-matching) instead of demoting.
- **Shift-click** demotes to an explicit range.

## `Ctrl/Cmd+A` escalation

The first `Ctrl/Cmd+A` selects the loaded set as explicit. A second consecutive press (or any
press while already all-matching) escalates to all-matching via `api.selectAllMatching()` —
**only** when `capabilities.selectAllAcrossPages` is true; otherwise it is a no-op (the loaded
explicit set is kept).

## Pre-selected rendering of scrolled-in rows

Cells render their selected state through the core `isRowSelected(selection, rowId)` helper,
which covers both variants. Under an all-matching selection, rows scrolled into view render
pre-selected automatically (matching the scope minus the exclusion set) — there is no need to
materialise the full id set.

## The filter-equality invariant

An all-matching selection is only valid while its `scope.filter` canonically equals the active
view filter. The grid enforces this at every ingress:

- `setSelection` rejects an all-matching selection whose `scope.filter` differs from the active
  filter with a `validation` `GridError`.
- An `initialState` / `applyState` restore carrying a mismatched all-matching selection
  **auto-clears** it to an empty explicit selection (emitting `selectionChange` with
  `source: "view-change"`).
- A view-query change (the filter or column filters change) **auto-clears** an all-matching
  selection (explicit selections are kept), again with `source: "view-change"`.
- A `row-delete` patch prunes the id from `excludedRowIds` (all-matching) or `rowIds`
  (explicit), emitting `selectionChange` with `source: "patch"`. A reinserted same-id row
  re-enters the matched set under all-matching, and stays unselected under explicit.

`api.selectAllMatching()` always satisfies the invariant because it builds `scope` from the
current effective filter via `buildAllMatchingScope`.

The `SelectionChangeEvent.source` union is `"api" | "state" | "patch" | "view-change"`.
