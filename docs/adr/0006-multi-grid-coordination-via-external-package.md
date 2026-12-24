# Multi-grid coordination via external @bmesh/multi-grid package

Status: Superseded by ADR-0020 (2026-12-22). The coordinator, `<MultiGrid>` and `MatchSet` described here no longer exist.

Multi-grid coordination ships as a separate package `@bmesh/multi-grid` rather than as a feature of `@bmesh/core` or `@bmesh/react`. The package exposes a `MultiGrid Coordinator` that takes a pair of `Grid` instances (two grids in the first version; see Amendment below), owns a `MatchSet` (matches with `leftIds: string[]` + `rightIds: string[]` to support 1:1, 1:N, N:1, and N:M cardinalities), and synchronizes scroll, focus, and *visual* partner-row highlighting. To enable this, `@bmesh/core` exposes a minimal observable surface on `gridApi` — `onRowClick`, `onRowFocus`, `onScroll`, `scrollToRow`, `focusCell`, `highlight(rowIds, className)`. Default behaviors: scroll syncs **by-pair** (selecting a row scrolls its partner into view) not locked; selection syncs **as a highlight CSS class** (`.bmesh-paired-highlight`) not as actual selection state; filter and sort remain independent per grid; layout is side-by-side or stacked, user-chosen.

We picked external coordinator over building multi-grid into core because the dominant use case is single-grid; carrying multi-grid plumbing in every base bundle would tax the 95%. Keeping it in a separate package also lets the coordinator pattern evolve independently — drag-and-drop matching, N>2 grids, custom highlight strategies, all without touching core. The "highlight not selection" choice is deliberate: if selecting a row on the left also selected the partner on the right, bulk actions would silently target both grids' data, which corrupts the semantics of "selection = what the user picked." Visual-only highlight preserves clean bulk-action semantics. Independent filter/sort matches finance reality: the two sides of a match almost always have different schemas, different orderings, and different lifecycles.

## Considered Options

- Multi-grid as a feature of `@bmesh/core` — rejected; bloats every base bundle for a minority feature.
- Coordinator built into `@bmesh/react` — rejected for the same reason; coordinator is its own concept worth its own package.
- 1:1 matches only — rejected; cash finance routinely has 1:N (one bank credit = three internal entries).
- Locked scroll (row 1 left = row 1 right) — rejected; the two sides have different row counts and orderings in nearly every real finance scenario.
- Selection truly synced across grids — rejected; corrupts bulk-action targeting.

## Consequences

- `@bmesh/core` must expose row-click / row-focus / scroll events as observable channels, plus `scrollToRow` / `focusCell` / `highlight` imperative methods. These are zero-cost when no coordinator is attached.
- The coordinator can be reimplemented or replaced by users — the public API is the only contract. We may ship variants later (e.g., a drag-and-drop matching coordinator).
- Drag-and-drop manual matching, N-grid coordination (N > 2), and cross-grid bulk action targeting are explicitly out of the scope of the first version but are additive on top of the same surface.

## Amendment (2026-06-02, Phase 19 planning)

The opening "takes 2+ Grid instances" contradicted the pair-only body and the N>2 deferral. The public API of the first version is capped at **two** grids; the coordinator's internal match index is keyed by `(gridName, rowId)` so widening to N>2 remains data, not architecture. See `docs/plans/2026-06-02-phases-10-22-design.md` §5 Phase 19.
