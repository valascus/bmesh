---
"@bmesh/editing": minor
"@bmesh/react": minor
---

Cell editing without a channel: `const editing = useCellEditing({ onCellEdit })`, `useGridApi({ adapter, getRowId, editing })` and `<CellEditing session={editing} />`. The grid connects its adapter, also a later one, and has an edit session of its own. `editing` stays the same object and has the methods of the session; before the grid is there `beginEdit` returns an error. A new `gridKey`, a grid that opens again and one that `<Activity>` shows again take over what was not saved, and the answer of a save on its way. Use one `useCellEditing` for each grid.

`onCellEdit` gets the `field` of the column beside its `columnId`; it is `undefined` for a column without one. `token` goes on growing when the grid is made anew. `channel.connect` gives back an adapter that it has connected already.

`createEditChannel`, `createEditSession` and `useCellEditing({ api, channel, onCellEdit })` work as before. New types: `GridEditing` in `@bmesh/react`, `GridCellEditing` and `CellEditingOptions` in `@bmesh/editing/react`.
