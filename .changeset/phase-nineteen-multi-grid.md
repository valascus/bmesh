---
"@bmesh/multi-grid": minor
"@bmesh/themes": minor
---

Add `@bmesh/multi-grid`: a pair-only coordinator for finance workflows.

- `createMatchSet` / `buildMatchIndex` — a cardinality-agnostic `(gridName, rowId)` partner index over `MatchSet` rows (1:1, 1:N, N:1, N:M).
- `createMultiGrid` — a framework-neutral coordinator that takes two already-created `GridApi`s, subscribes to `rowClick` (or `rowFocus`), and applies a replace-on-interaction, per-direction `.bmesh-paired-highlight` to partner rows on the opposite grid. Classifies partners by render tier (`in-window` / `cached` / `unloaded`), scrolls the first reachable partner into view, emits `onPair` (with visible/hidden counts) and `onClearPair`, and exposes `destroy()` that removes every listener. It never syncs real selection.
- `<MultiGrid>` — a thin React layout wrapper (side-by-side / stacked) that mounts the coordinator and tears it down on unmount.

Adds the `.bmesh-paired-highlight` color rules to `@bmesh/themes` `light.css` / `dark.css` (token-driven, under `:where(...)` zero-specificity selectors on the public `.bmesh-row` / `.bmesh-pinned-row` box).

Consumes the Phase-19 core scroll primitives (`GridScrollEvent.source`, `RowCache.findAbsoluteIndexByRowId`, the absolute-index `scrollToRow` path) and the T0.7 highlight model.
