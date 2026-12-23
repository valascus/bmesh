# v1 scope: finance platform-ready, with architectural seams for big-finance features

> **Note, 2026-12-23.** Parts of the lists below are no longer so. Cell editing and range paste are built
> ([ADR-0025](./0025-editing-seams-and-the-editing-package.md)). Select all follows
> [ADR-0018](./0018-scoped-selection-policies-and-range-resolution.md); sums over a selection exist
> (`getSelectionSummary`).
> Child rows are described in [ADR-0017](./0017-group-tree-expansion-and-child-rows.md), saved views in
> [ADR-0023](./0023-view-state.md).

v1 is scoped to land a finance platform on top of bmesh without forcing the finance app to reinvent grid-shaped infrastructure. Features that finance teams *need* are in v1; features that *advanced financial workloads* (regulatory blotters, derivatives risk grids, multi-venue OMS) will eventually want are deferred but have the architectural seams in place so they ship later as additive packages, not rewrites.

This ADR exists to record (a) what v1 commits to, (b) what v1 deliberately defers, and (c) which seam each deferred feature will plug into. A future reader picking up "add pivot" or "add drag-and-drop matching" should be able to consult this list and confirm the architecture already supports it.

## In v1 (finance-ready)

Phase 4-5 planning updates the initial package map: BaseUI-backed defaults live in a separate optional `@bmesh/base-ui` package introduced in Phase 5. `@bmesh/react` remains the structural React shell and must not depend on BaseUI. This changes v1 from the original 9 package skeletons to 10 named packages once Phase 5 lands.

| Capability | Package |
|---|---|
| Pull-model adapter contract with capability negotiation | `@bmesh/core` |
| Tree filter expressions, multi-sort, server-side grouping & aggregations | `@bmesh/core` |
| Live updates via mixed `Patch` types (cell-update / row-update / row-insert / row-delete / row-move) | `@bmesh/core` |
| Fixed-height DOM rendering, horizontal column virtualization, sticky header, L/R pinned columns | `@bmesh/react` |
| Bounded variable-height **Detail Rows** with `detailRenderer` / `detailExpanded` | `@bmesh/react` |
| Row multi-select + Excel-style range selection + copy-as-TSV | `@bmesh/react` |
| **All-Matching Selection** (select-all-across-pages, Gmail pattern) with adapter capability gate | `@bmesh/core` |
| `<GridToolbar>` with declarative `bulkActions`, confirm-dialog slot, and optional BaseUI default | `@bmesh/react` + `@bmesh/base-ui` |
| **Actions Column** type + row-context-menu events | `@bmesh/core` + `@bmesh/react` |
| BaseUI-backed default column menu, context-menu, and confirm-dialog components | `@bmesh/base-ui` (optional package introduced in Phase 5; BaseUI peer dep) |
| `cellClassName` / `rowClassName` + `cellClassRules` / `rowClassRules` conditional formatting | `@bmesh/core` |
| **Pinned Summary Rows** from adapter response or static config | `@bmesh/core` |
| CSV export (loaded / filtered / selected) + adapter export for "all" scope | `@bmesh/core` |
| Excel export | `@bmesh/export-excel` (ExcelJS peer dep) |
| Print stylesheet | `@bmesh/themes` |
| **MultiGrid Coordinator** with M:N `MatchSet`, by-pair scroll, partner-row highlight, side-by-side or stacked layout | `@bmesh/multi-grid` |
| Finance cell renderers (Status Badge, Confidence, Delta) + Tone tokens (danger/success/warning/info/neutral) | `@bmesh/finance` + `@bmesh/themes` |
| WAI-ARIA grid **or treegrid** pattern (treegrid when grouping is active or detail rows are configured; the keyboard map is shared) + AG-Grid-style keyboard map + live announcements | `@bmesh/react` |
| `Intl.*` value formatting + flat `messages` map + RTL via CSS logical properties | `@bmesh/core` + `@bmesh/react` |
| Versioned JSON **Grid State** + `useUrlState` hook | `@bmesh/core` + `@bmesh/react` |
| `AbortSignal`-threaded queries with typed `GridError` in state machine | `@bmesh/core` |

## Deferred — architectural seams in place

| Deferred feature | Why deferred | Seam already in v1 |
|---|---|---|
| Inline cell **editing** (single-cell, type-driven editor widgets) | Read-only is enough for finance; editing is its own UX project | Adapter contract has optional `writeCells` / `insertRows` / `deleteRows` slots; `Patch` already handles structural changes; renderer mode handles `editingCell` markup. |
| **Range paste** (TSV → range) | Depends on editing | Range selection is in v1; paste handler just needs to call (future) `writeCells`. |
| **Undo/redo** | Depends on editing; needs a history model | Mutations go through the adapter; a wrapper coordinator can intercept. |
| **Fill handle** (drag-to-extend selection) | UX is its own can of worms (series prediction, pattern fill) | Range selection model is in v1; fill handle is a separate keyboard/mouse FSM on top. |
| **Pivot tables** (rows × cols × measures) | Real pivot UX takes weeks beyond grouping | Column system allows dynamic columns from query response; aggregation slots reserved for (row-group × pivot-group) intersections in `Query`. |
| **Aggregates over current selection** ("3 rows selected, $15.4k sum") | Needs adapter capability for aggregating arbitrary `Row ID` lists | `Selection` state is exposed; capability can be added. |
| **Tree-data rows** (org chart, file tree where rows have parentId) | Different from group-grouping; not a finance need | **Synthetic Row** support handles arbitrary tree structure today; lazy-load on expand is already wired for groups. |
| **Drag-and-drop matching** across grids | UX choice; not all multi-grid use cases want it | `gridApi.events` exposes drag-start/drop targets; coordinator can layer DnD on top without core changes. |
| **N>2 grid coordination** | 2-grid covers ~all finance | `MultiGrid Coordinator` already takes a `grids` record keyed by name; widening to N is data, not architecture. |
| **Cross-grid bulk-action targeting** | "Selection sync as highlight" is the v1 default for safety | Coordinator already knows the **MatchSet**; a bulk-action mode can opt in to expanding the action's row-set across partners. |
| **PDF export** | Server-side via adapter is the right path; no point bundling pdfmake in v1 | Adapter `exportRows(query, "pdf")` capability slot is in the contract. |
| **Variable-height-default rendering** (per-row measured) | MVP picked fixed-height for perf and predictable scroll | **Renderer Mode** abstraction; `MeasuredHeightDomRenderer` is a known future mode. |
| **Canvas rendering** | Reserved for million-row extreme density | **Renderer Mode** abstraction; `CanvasRenderer` is a known future mode. |
| **Multi-user collaboration** (presence cursors, cell locks) | App territory, mostly | `subscribe()` `Patch` model can be extended with presence events; cell-level highlight is already a thing. |
| **Cell-level audit history UI** (who changed what when) | App territory; needs storage we don't own | `Detail Row` is the natural surface when needed. |
| **Comments / notes / attachments per row** | App territory | Hook into `Detail Row` or `rowClassName` for a "has comments" badge. |
| **4-eyes approval workflow** | App / workflow-engine territory | `Bulk Action.requiresConfirm` is the simplest layer; richer workflows are app code. |
| **Rules engine integration** | App territory | Adapter is the boundary; rules engine sits in the backend. |
| **Aggregates-over-selection** | (See above) | (See above) |
| **Saved views catalog UX** (named views, sharing) | App territory; we provide primitives | **Grid State** is JSON, `useUrlState` ships, serializer is in core. |
| **Permission-driven column/cell visibility** | App territory | Column visibility is in `Grid State`; conditional formatting can hide cells. |
| **GraphQL adapter** | Real cursor pagination is in the contract; we just don't ship the package yet | Pagination contract handles cursor mode. `@bmesh/adapter-graphql` is a known future package. |
| **OData adapter** (standalone, hand-rolled OData client) | Same | Same. `@bmesh/adapter-odata` known. **Distinct** from configuring DevExtreme's own `ODataStore` behind `@bmesh/adapter-devextreme-datasource-loader`'s wire-agnostic translator — that is `@bmesh/adapter-devextreme-odata`, also v2 (ADR-0013). |
| **Custom column-type registry** | `type: "custom"` with `subtype: string` is enough for v1 extensions like `@bmesh/finance` | Hybrid registry pattern can layer on without breaking the closed-union discriminator. |
| **Schema-aware adapter caching** (e.g. `staleTime`, optimistic invalidation) | Out of scope; `AbortSignal` + manual `invalidate` is enough for v1 | Capability slot can be added; adapter authors implement their own caching today. |

## Considered Options for v1 scope

- "Generic finance grid, finance as a later concern" — rejected; the finance use case forced clarity on multi-grid, pinned rows, conditional formatting, bulk actions, and detail rows that would otherwise be unprincipled.
- "Full AG-Grid-Enterprise parity in v1" — rejected; pivot, fill handle, editing, undo/redo, and tree-data each take weeks. Finance-ready is a tighter, more honest milestone.
- "Finance-only library, drop the 'generic grid' framing" — rejected; the abstractions (Adapter, Capabilities, Column types) are generic on purpose. `@bmesh/finance` and `@bmesh/multi-grid` are add-ons, not the core identity.

## Amendment (2026-06-02, Phases 10–22 planning)

The package roster is updated by ADR-0013: the adapters become `@bmesh/adapter-kit` (authoring base + `createCallbackAdapter`), `@bmesh/adapter-rest`, and `@bmesh/adapter-devextreme-datasource-loader`, taking the published v1 set to ~11 packages (the "10 named packages" above is superseded). `@bmesh/adapter-devextreme-odata` is a v2 package. The conditional-formatting row also gains arbitrary inline `cellStyle`/`rowStyle` (ADR-0014), and CSV export gains a viewport-independent `ExportRequest` (ADR-0013). The canonical roster and per-phase scope live in `docs/plans/2026-06-02-phases-10-22-design.md` §4–§5.
