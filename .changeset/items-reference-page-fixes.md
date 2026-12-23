---
"@bmesh/core": patch
"@bmesh/react": patch
"@bmesh/base-ui": patch
"@bmesh/themes": patch
---

Fixes found by building a whole page with the grid:

- `useGridSelector((s) => s.openRowId)` renders again when a row is opened or closed.
- A header shows its place in the sort only when several columns sort, and the number has no id that a second grid on the page repeats.
- A direction chosen in the column menu sorts by that column alone. The toolbar's sort keeps the other columns, as before.
- The actions of a column that the page adds with `columns` are shown, not only those of a column of the adapter.
- Escape closes a truncation tooltip wherever the focus is (WCAG 1.4.13).
- The chevron of a split row says the name from `interaction.rowName`.
- `peekSelectionSummary` stays fresh while a scroll loads rows. A bulk bar over a select-all asked the server again for each block.
- `InMemoryAdapter.setData` also tells of a changed field that no column shows, with a `row-update`.
- `BMeshContextMenu` heeds `disabled` and `visible` of the row actions, shows nothing for a row without actions, opens in `portalContainer`, and has the look of the column menu.
