---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/finance": patch
---

One list of columns, rows of a component, and a start with a part of a state.

- **`defineColumns<Row>([...])`** in `@bmesh/react` makes one list for the adapter and the grid. The `id` is the `field` when a column has none, and `value` in `renderCell` has the type of that field. Two lists, and definitions written by hand, work as before.
- **An overlay may repeat what the adapter says of a column.** `field`, `type`, `filterOperators`, `values`, `currency`, `timeZone`, `serverKey`, `groupable` and `editable` are accepted when they are equal, and refused by name when they are not. The first three were always refused; the others were ignored. Functions are not compared: those of the adapter count.
- **`useLocalRows({ rows, columns, getRowId })`** in `@bmesh/react` is the in-memory adapter of a component, one for each mount. New `rows` are shown as changes, so the selection, the open groups and the scroll stay. Rows without an id of their own are an error in the grid, which keeps the rows it has until good ones come; nothing throws. A grid on a server does not bundle it.
- **`setAdapter(adapter, columns)`** swaps both in one step, and `useGridApi` does so when both change in one render. Before, an adapter without one of the old columns' fields was refused and the old rows stayed.
- **`initialState`** may be any part of a state, without a `version`: `{ groupBy: [{ field: "status" }] }`. Its type is `InitialGridState`.
- Row `actions` in an overlay of an adapter's column are used; they were ignored.

**What to do:** remove a `valueGetter` that stands beside a `field`, or in an overlay of a column that the adapter reads itself. It was never called, and is an error now. Use `formatValue` or `renderCell` to show something else.
