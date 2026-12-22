# N independent grids, linked tables and the multi-grid package

Status: Accepted (2026-12-22). Supersedes ADR-0006. Source: master plan `the v2 plan` D-19, D-33, §7.12, §8.8.

ADR-0006 shipped a coordinator for exactly two grids that owned a layout component, an immutable match set and a partner highlight. The finance workspace needs something else: any number of panes in a layout the app controls, with columns and horizontal scroll that can be kept in step.

## Decision

- A workspace is N independent grids plus an app-owned shell. bmesh knows nothing about layouts. Cross-grid concerns are app code or opt-in helpers over the public API.
- `@bmesh/multi-grid` stays as the package for those helpers and depends on `@bmesh/core` only. `createMultiGrid`, `<MultiGrid>` and `MatchSet` are deleted.
- `linkColumns(apis, options)` syncs order, hidden, pinned and widths of the shared columns. The first grid wins when the link starts; then the last editor wins. A grid's own columns go after the shared ones.
- `linkScrollX(apis, options)` syncs the horizontal offset in pixels. Each scroller clamps to its own width.
- Sort, filters, search, groupBy, selection, expansion, density and vertical scroll are never linked.

## How loops are prevented

- **Columns.** Core emits `columnsChange` with an origin. The link writes with origin `link` through `applyColumnState` and ignores `link` events. It sends only the columns named in the event, so a deliberate difference (a column locked visible on one side) is never sent back.
- **Scroll.** The link remembers the offset each scroller ended up at after a write, including a clamped one, and ignores events at that offset. An event can be older than a write of the same frame, so before following one the link reads the scroller itself.

## Consequences

- Core gains one event channel and one method. Single-grid apps do not load the link code.
- Following writes the other scroller directly: no fetch and no React state. The header strip moves in the same frame.
- Partner-row highlight is app code (`rowClick` plus `highlight`) until `linkHighlight` with a mutable `MatchIndex` is needed.
- Two separate links that share a grid do not chain, because a `link` change is never copied again. Link such grids in one call.
