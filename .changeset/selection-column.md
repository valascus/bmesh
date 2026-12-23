---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/multi-grid": patch
"@bmesh/themes": patch
---

A column of checkboxes: `columns: [selectionColumn()]`, an import of its own. Every data row has one, Shift takes a range, the header has one for every matching row (`header: "none"` leaves it out), and group rows have one for all their rows. The column is always the first of its side, and it is in no view, copy or export. The names come from `interaction.rowName` and the messages `bmesh.selection.*`.

`interaction.isRowSelectable` now does something: no click, key or checkbox changes such a row.

`useGridSelector` and other listeners read the right precision of `selectionCount` right after a row was ticked or unticked; it said `approximate` for an exact count.

Ctrl+A in a grid that cannot select all rows takes every loaded row, not only those that are drawn. `canSelectGroups(api)` says whether whole groups can be selected now. A live change that moves a ticked row to another group is published at once.

**Changed:** `interaction.selectionColumn` is gone (nothing read it), and with it the type `SelectionColumnOptions` of `@bmesh/core`; `@bmesh/react` exports one for `selectionColumn()`. In `renderGroupRow`, `selection`, `selectable` and `toggleSelection` are gone (they did nothing), and `checkboxProps` belong on an empty `<span>`, where the column puts the checkbox. The message `bmesh.group.select` has a singular.
