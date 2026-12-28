---
"@bmesh/editing": minor
"@bmesh/react": minor
"@bmesh/core": minor
---

Cell editing without a channel: `const editing = useCellEditing({ onCellEdit })`, `useGridApi({ adapter, getRowId, editing })` and `<CellEditing session={editing} />`. The grid connects its adapter, also a later one, and has an edit session of its own. `editing` stays the same object and has the methods of the session; before the grid is there `beginEdit` returns an error. A new `gridKey`, a grid that opens again and one that `<Activity>` shows again take over what was not saved, and the answer of a save on its way, when they are on the same adapter or an equal `sourceId`; over other data nothing goes along. The same goes for an adapter that is replaced in place, also with a channel, when both have a `sourceId` and they differ. Use one `useCellEditing` for each grid.

`onCellEdit` gets the `field` of the column beside its `columnId`; it is `undefined` for a column without one. `token` grows with every save of the page, also when the grid is made anew. `getEditing` and `isDirty` count what is listed as not saved, also after a change of the adapter. A save that waited goes to the `onCellEdit` that its grid had last, not to that of a later `api`. `channel.connect` gives back an adapter that it has connected already.

`createEditChannel`, `createEditSession` and `useCellEditing({ api, channel, onCellEdit })` work as before. The diagnostics event `adapter-swapped` has `from` and `to`, the `sourceId` of both adapters. New types: `GridEditing` in `@bmesh/react`, `GridCellEditing` and `CellEditingOptions` in `@bmesh/editing/react`.
