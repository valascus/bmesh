---
"@bmesh/editing": minor
"@bmesh/react": minor
"@bmesh/core": minor
---

Cell editing. `@bmesh/editing` gains `createEditSession` (`mode: "cell"`) and `createEditChannel`, and a new entry `@bmesh/editing/react` with `useCellEditing` and `CellEditing`, plus `@bmesh/editing/styles.css`. A cell opens with F2, Enter, a double click or, when asked for, typing; Enter, Tab and a click elsewhere save, Escape cancels. Text, money, number, date and select editors are built in. Only an act of the user sends a value; whatever else ends an edit keeps the text as a marked draft. The saves of a cell go out one after another. A cell without a mark shows what the server has; in doubt it is marked and its row is read again. A save without an answer counts as failed after `saveTimeout` (30 seconds). Live patches are applied at once, also under an open editor. What is not saved and not on screen is listed. `afterEdit: "hold"` (default) keeps a saved row in place until the grid has to load more rows; then it goes to its real place, and no row is missing or there twice. A sort, a filter, a search and a refresh put it there too. What is on screen keeps its place when that happens, and a screen reader hears when the row with the focus went (`editing.rowWent`).

`@bmesh/react` gains the types `RenderEditor` and `EditorRenderContext` and the optional `renderEditor` of a column overlay; `@bmesh/core` gains the `editing.*` messages of the cell editor. A grid that does not import the package does not grow.
