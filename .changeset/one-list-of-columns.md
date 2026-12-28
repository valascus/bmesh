---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/finance": patch
---

One list of columns, rows of a component, and a start with a part of a state.

- **`defineColumns<Row>([...])`** in `@bmesh/react` makes one list for the adapter and the grid. The `id` is the `field` when a column has none, and `value` in `renderCell` has the type of that field. Two lists, and definitions written by hand, work as before.
- **An overlay may repeat what the adapter says of a column.** `field`, `type` and `filterOperators` are accepted when they are equal; other ones are refused, by name. Another `values`, `currency`, `timeZone`, `serverKey`, `groupable` or `editable`, and a `valueGetter` that is never called, are ignored as before, and development now warns once per column. Functions are not compared: those of the adapter count.
- **`useLocalRows({ rows, columns, getRowId })`** in `@bmesh/react` is the in-memory adapter of a component, one for each mount. New `rows` are shown as changes, so the selection, the open groups and the scroll stay. Rows without an id of their own are an error in the grid, which keeps the rows it has until good ones come; nothing throws. A grid on a server does not bundle it.
- **`setAdapter(adapter, columns)`** swaps both in one step, and `useGridApi` does so when both change in one render. Before, an adapter without one of the old columns' fields was refused and the old rows stayed. In React the new adapter comes in also when its columns do not fit: they are left out, and development says so. A swap that leaves only hidden columns shows the first of them.
- **`initialState`** may be any part of a state, without a `version`: `{ groupBy: [{ field: "status" }] }`. Its type is `InitialGridState`.
- `actions` in an overlay of an adapter's column of type `actions` are used, unless the list is empty; they were ignored.
- `selectionColumn()` needs no type argument beside other columns.
