---
"@bmesh/core": minor
"@bmesh/editing": minor
---

Row mode: the lines of a form in a grid, edited as a whole. `connectRows` shows the rows of a `DraftSource` (the
app writes one for its form library), and the session of `createRowSession` opens, checks, commits and cancels
them, adds, duplicates and removes within the limits of the form, and takes a paste or a CSV file (`csvToPaste`).
`columnErrors` gives the checks of the columns to the rules of the form. `checkDraftSource` of
`@bmesh/editing/testing` tests a source. `DraftSource` has an optional `batch`, and its rules are written down.

`useRowEditing` and `RowEditing` of `@bmesh/editing/react` draw a field in each cell of an open row, or the app's
editor over the whole row (`renderRowEditor`). A key renders one field. Fields are there for the rows that the grid
draws and for the one with the focus; those of a row that was scrolled away come again with what was typed.

A form that refuses always says so; Escape goes back to what a reset brought (`getBase` of the source); text that is no
value does not go out of a locked field. What a paste left out is shown below the field, in rows and in new items.
