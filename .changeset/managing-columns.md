---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
"@bmesh/themes": minor
---

Managing columns. `@bmesh/base-ui` gets `BMeshColumnChooser`, `BMeshColumnInsert` (the "+" at the edge of a header; `insert` of `BMeshColumnHeaderControls`) and the toolbar parts `BMeshToolbarSearch`, `BMeshToolbarFilters`, `BMeshToolbarGroups`, `BMeshToolbarSort` and `BMeshToolbarCustomise`. `@bmesh/react` has their models, `useColumnChooser` and `useToolbarModel`, and the acts behind them, for your own design system.

The column menu can also move a column left and right, make it narrower and wider, and add a hidden column after it. Afterwards the focus is on the header cell, also when the column moved, and the live region says what happened. A system column has no menu.

`lockVisible` works now: `setColumnVisibility(id, false)` returns a `validation` error for such a column.

Fixed: a mouse click on an item of the column menu ran it up to three times, and dragging a header moved the hidden columns to the end of the order.
