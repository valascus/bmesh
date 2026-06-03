# Render composition: host/box separation for conditional styling, flash, and highlight

Conditional formatting (Phase 10), live-update flash (Phase 13), and multi-grid partner highlight (Phase 19) all write classes, styles, and attributes to the same virtualized row/cell DOM on the same imperative subscription tick. They share **one composer**, and virtualization safety is guaranteed **by construction** through a private *positioner host* / public *semantic box* separation — not by a runtime property denylist. Consumer styles and classes only ever target the public semantic box; the private host owns `transform`/`height`/`position`/`width` and receives no consumer input, so arbitrary `cellStyle`/`rowStyle` (the AG-Grid-parity decision) can never corrupt offsets, scroll extent, or row reuse.

This is recorded separately from the state/selection contract (ADR-0011) because it is a rendering-pipeline concern. It extends ADR-0009 (cell display pipeline: `formatValue` / `renderCell`), and cross-references ADR-0005 (structural CSS only — tone/highlight class *names* ship structural, colors live in `@hbfs-grid/themes`), ADR-0004 (the shell's DOM-mutation render path), and ADR-0003 (flash and partner-highlight ride the live-`Patch` tick).

## Host/box separation

- **Rows:** a private `.hbfs-grid-row-positioner` host owns `transform`/`height`/`position`; the public `.hbfs-grid-row` semantic box fills it and carries `rowStyle`, `rowClassName`/`rowClassRules`, built-in state classes, highlight classes, and `data-hbfs-grid-row-id`. This applies to **every virtual body-row variant** — data, group (`.hbfs-grid-group-row`), and detail (`.hbfs-grid-detail-row`) — and to the pinned path (`.hbfs-grid-pinned-row-positioner` → `.hbfs-grid-pinned-row`). Cost: one extra DOM node per pooled row.
- **Cells:** only horizontally-positioned **main** cells have a `.hbfs-grid-cell-positioner` (position/inset/width); the public `.hbfs-grid-cell` carries `cellStyle`/`cellClassName`. **Pinned-column** cells are direct `.hbfs-grid-cell` semantic boxes (no positioner). No extra node for cells — the split already exists.

## The composer

On the `subscribeCell` / `subscribeRow` tick (and the React custom/registered renderer path), the composer writes to the **public boxes only**: built-in → conditional → highlight classes (union); consumer `cellStyle`/`rowStyle`; and **flash as a `data-hbfs-grid-cell-flash` attribute** (not a class, to avoid collision). Because the public box never holds virtualization geometry, there is **no runtime denylist and no silent property dropping** on the public path. *Structural-last* writes remain a defensive invariant on the private hosts only (internal). The composer tracks consumer-set style keys per element and deletes keys absent from the new style object on each tick **and on recycle**, and cancels any pending flash timer on recycle (pool nodes are keyed by index).

## Documented boundary

> Conditional styles target the allocated presentation box. They may change appearance and inner layout, but do not resize virtual rows or columns. Use grid sizing APIs, detail rows, or a custom renderer for geometry changes.

## Considered Options

- **Apply consumer styles directly to the row/cell element + a property denylist** — rejected; a denylist cannot enumerate every layout-breaking property (`inset`, `margin`, `padding`, `min/maxHeight`, shorthands, `all`), so the safety guarantee would be best-effort.
- **Bundle this into ADR-0011 (state/selection)** — rejected; it is a rendering concern, not state. It belongs with the display pipeline.
- **Lift conditional/flash cells off the imperative fast path into React-matched cells** — rejected; defeats the thousands-of-updates-per-second performance posture.

## Consequences

- A structural change to the Phase 3 row pool across data/group/detail/pinned paths; `.hbfs-grid-row-positioner` and `.hbfs-grid-pinned-row-positioner` are added to `docs/STRUCTURAL-CSS-ALLOWLIST.md` when the Phase 10 CSS lands.
- One composer is built in Phase 10 (its first consumer) and reused by Phases 13 and 19, so highlight rendering (`snapshot.highlights`, previously unconsumed) and live flash share the same public-box write path.
- Arbitrary `cellStyle`/`rowStyle` is safe to expose without a guard list, satisfying the AG-Grid-parity decision without compromising virtualization.
