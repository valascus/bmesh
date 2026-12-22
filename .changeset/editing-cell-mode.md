---
"@bmesh/editing": minor
"@bmesh/react": minor
"@bmesh/core": minor
---

Cell editing. `@bmesh/editing` gains `createEditSession` (`mode: "cell"`) and `createEditChannel`, and a new entry `@bmesh/editing/react` with `useCellEditing` and `CellEditing`, plus `@bmesh/editing/styles.css`. A cell opens with F2, Enter, a double click or, when asked for, typing; Enter, Tab and a click elsewhere save, Escape cancels. Text, money, number, date and select editors are built in. A pending save and a failed one stay on their cell with the user's value. Answers may come late and in any order: per field, a newer edit, live patch or refresh always stays. `afterEdit: "hold"` (default) keeps the row in place until the next query or refresh.

`@bmesh/react` gains the types `RenderEditor` and `EditorRenderContext` and the optional `renderEditor` of a column overlay; `@bmesh/core` gains twelve `editing.*` messages. A grid that does not import the package does not grow.
