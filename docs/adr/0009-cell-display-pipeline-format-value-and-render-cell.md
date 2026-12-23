# Cell display pipeline: framework-agnostic `formatValue` in core, framework-specific `renderCell` in shell

Display metadata lives on a generic `ColumnOverlay` type in `@bmesh/core` — one entry per column the consumer supplies to `createGrid` / `<BMesh>`. `ColumnOverlay` carries an optional `formatValue(value, row, col, ctx: FormatContext) => string`, pure and deterministic, used wherever the grid needs a human-readable string without the renderer: ARIA labels, live-region announcements, copy-as-TSV, default cell text. Per-type defaults derive from the matching `ColumnDef.type` plus overlay config: `Intl.NumberFormat` for `number`/`currency` with `numberFormat`, `Intl.DateTimeFormat` for `date` with `dateFormat`, `enumLabels` lookup for `enum`, `booleanLabels` for `boolean`. `Adapter.columns` (the schema, per ADR-0008) carries no `formatValue`; the presentation defaults that already live on Phase 1's `ColumnDef` (such as `header`) are overlay-overridable. Machine-output paths (CSV export, JSON state, query values) bypass `formatValue` and serialize raw values (ISO dates, raw numbers) so downstream tools don't choke on locale formatting.

`@bmesh/react`'s `ReactColumnOverlay` extends the core `ColumnOverlay` with `renderCell(props: CellRendererProps<TRow>) => ReactNode` for React-specific rendering. `<BMesh>` also accepts a `customRenderers` prop — a registry mapping `subtype: string` (on `type: "custom"` columns) to React component types. Render precedence at the cell level is **overlay `renderCell` → registered `customRenderers[subtype]` → default text cell** rendering the `formatValue` output. Registered renderers are *React components* (not callbacks), so they may call a `useCellValue(rowId, columnId)` hook for fine-grained patch subscription; default text cells use imperative DOM mutation on `cell-update` patches (an implementation strategy under ADR-0003 and ADR-0004) and overlay `renderCell` cells re-render through React diffing by default.

We picked a split surface (string formatter in core, ReactNode renderer in shell) so the core stays framework-agnostic but still ships every path that needs a human-readable string (export to TSV, ARIA, debug). We picked component-not-callback for registered renderers because cell-level patch subscription depends on hook usage; making registry entries components is a small ergonomic cost that buys clean per-cell live updates without forcing every consumer through the hook. We picked a prop-based registry over a context-provided one because multi-grid finance views may want different renderers per side, and a provider forces a single registry per subtree.

## Considered Options

- `renderCell` in core typed as `(props) => unknown` and asserted by the shell — rejected; weakens type safety and pollutes core with React-shaped concepts.
- Registered renderers as callbacks `(props) => ReactNode` — rejected; callbacks cannot call hooks, so per-cell `useCellValue` subscription would not work.
- Context-provided renderer registry — rejected; multi-grid finance needs per-grid registries, and provider nesting becomes the API.
- CSV export reusing `formatValue` — rejected; localized strings in CSVs break downstream finance/finance tooling.

## Consequences

- Finance cell renderers (`StatusBadge`, `Confidence`, `Delta`) ship as React components in `@bmesh/finance` (Phase 18); consumers register them via `customRenderers`.
- Copy-as-TSV (Phase 4) uses `formatValue`; CSV export (Phase 15) does not. **Amended (v2, D-29, INV-21):** with `cellCopy()` a copy has raw values (`copyValue`, else `exportValue`, else the label of a status, else the value). Without that option it still has the text on screen (DV-08-55). Excel export (Phase 15) may opt into `formatValue` via a per-export setting.
- ARIA labels initially reuse the `formatValue` string; richer ARIA (e.g. "$1,234.56" announced as "one thousand two hundred…") is a Phase 4 addition without breaking compatibility.
- The `currency` column type keeps `currency` as a required schema field; locale variants are layered through `numberFormat` overlay.
