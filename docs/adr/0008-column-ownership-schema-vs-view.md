# Column ownership: Adapter declares schema, Grid declares presentation

> **Note, 2026-12-23.** The split between schema and presentation holds. Changed: `currency` of a `currency`
> column is optional; a change of the `columns` option is applied in place
> ([ADR-0015](./0015-fetch-determinism-and-grid-lifecycle.md)); computed columns add to the schema
> ([ADR-0021](./0021-query-surface-and-column-values.md)); what a user saves of the columns is the view
> ([ADR-0023](./0023-view-state.md), [View state](../../apps/docs/src/content/docs/view-state.md)).

`Adapter.columns` is the schema authority — it defines `id`, `field`, `type`, and the server-translatable filter operators for every queryable column. The grid declares an optional single `columns` array of overlay entries (the generic `ColumnOverlay` type lives in `@bmesh/core`; `@bmesh/react`'s `ReactColumnOverlay` extends it with `renderCell` and other React-specific extensions — see ADR-0009). Entries whose `id` matches a **Schema Column** are treated as **Column Overlays**, carrying display metadata only (`header`, `formatValue`, `numberFormat`, `dateFormat`, `enumLabels`, class/style hooks, and shell-specific extensions); they may not change schema facts. Entries whose `id` does not match a Schema Column are **View-only Columns** and **must** be either `type: "actions"` or `type: "custom"` without a `field`; any other shape (and any `field` reference on a view-only entry) is rejected at construction. Three duplicate-id checks run at construction: duplicate ids within `adapter.columns` are rejected, duplicate ids within the consumer `columns` array are rejected, and the final normalized column list — Schema Columns with overlays merged in place, with View-only Columns appended — must have unique ids (catches a view-only entry whose id collides with a Schema Column id). At runtime, visibility, order, widths, and pinning are owned by `GridState.columns` (not by the overlay array), so `applyState` can toggle them without rebuilding the overlay list and `setColumnOrder`/`setColumnWidth`/`setColumnVisibility`/`setColumnPinning` write only to `GridState`. An overlay entry may carry `width` and `pinned` _only as initial defaults_: at construction those values seed the initial `GridState.columns.widths` / `GridState.columns.pinned` if `initialState` does not provide them, and never again. Construction-time normalization rejects any overlay that tries to change `type`/`field`/queryable operators with a `validation` `GridError`; query construction and `applyState` reject any reference to a View-only Column in sort/filter/group/aggregation clauses with the same typed error, and the previous query state is retained.

We picked hard validation over warn-and-allow because ADR-0002's capability negotiation exists specifically to keep the UI from offering operations the adapter cannot honor. A view-side override of column `type` would let a saved view ask for `between` on a column the server can only `eq` — the exact footgun capability negotiation is meant to prevent. Display options (`header`, `formatValue`, `numberFormat`, `dateFormat`, `enumLabels`) are view-owned and may override the matching `ColumnDef`'s presentation defaults at the grid's render layer; the schema `type` (and the required `currency` field for `currency` columns) stays adapter-authoritative. We picked a single `columns` prop with id-driven runtime classification over a split (`columnOverlays` + `viewOnlyColumns`) shape because the ergonomic cost of splitting outweighs the architectural clarity it buys; the schema/view rule is simple enough to validate at construction.

## Considered Options

- Single `columns` prop where overlay fields silently override schema fields — rejected; saved views silently break when the adapter's schema changes.
- Split props `columnOverlays` + `viewOnlyColumns` — rejected for ergonomics; runtime classification by `id` match is unambiguous and the typed `validation` error path catches misuse.
- Pure additive `viewOnlyColumns` with schema columns rendered automatically in adapter order — rejected; consumers need a single ordered render list (and the ability to hide schema columns by omission via `GridState.columns.hidden`).

## Consequences

- Construction normalization runs over (`adapter.columns`, `grid.columns`, `initialState.columns`) and returns a typed `validation` `GridError` if any entry violates the schema/view boundary or any sort/filter/group/aggregation clause references a View-only Column.
- The canonical query serializer (Phase 2) is a pure serializer of an already-valid `Query` and performs no column-aware filtering. Rejection of View-only Column references happens upstream at query construction and `applyState` validation; an invalid `Query` does not reach the serializer.
- Hidden Schema Columns remain queryable: saved sort/filter/group on a hidden column applies.
- Phase 5 column-mutation UI (`setColumnOrder`, `setColumnWidth`, `setColumnVisibility`, `setColumnPinning`) writes to `GridState.columns`, never to the overlay array.
- Adapter swap requires reconstruction (per ADR-0002 refinement), so column normalization runs again against the new schema.
- 2026-12-28: `timeZone` of a date column is a schema fact, because it decides which rows a day filter finds. `dateFormat.timeZone` of an overlay may differ, for one adapter in two zones; the filter keeps the zone of the definition, and development warns.

## Note, 2026-12-28

A state that names a View-only Column in a sort, filter, group or aggregation is no longer rejected: that clause is left out and named (ADR-0011). A setter that names one still returns `validation`.

The split still holds, and one list may now be written for both sides (`defineColumns`): an overlay may repeat a schema fact that is equal. A different `field`, `type` or `filterOperators` is refused, as ever, by name. What was ignored stays ignored, because pages work with it: another `values`, `currency`, `timeZone`, `serverKey`, `groupable` or `editable`, and a `valueGetter` that is never called (beside a `field`, or in an overlay of a column that the adapter reads itself). The adapter's definition counts, and development warns once per column and fact. The types of `defineColumns` allow no such getter. Functions such as `filterValue` are not compared, because a component makes them anew on each render; those of the adapter count. The `actions` of a column of type `actions` are presentation: the overlay's come first, unless they are empty.

A computed column can get another expression (`setComputedColumns`), and with it another type and a field. An overlay that has a `source` itself is the definition in one list, so it is not compared with the replaced one.

Because a repeated fact can stop fitting, an adapter and its overlays are swapped in one step: `setAdapter(adapter, columns)`, which `useGridApi` calls when both change in one render. What is refused changes neither. In React the new adapter still comes in, without the columns that do not fit: rows of the old source may not stay on screen. A swap that leaves only hidden columns shows the first of them.
