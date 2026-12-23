---
"@bmesh/core": minor
---

`ColumnDef.hidden` works: a column with `hidden: true` starts hidden, and `ColumnOverlay.hidden` says the same for a view and goes before the definition. It is a default. The initial state, a saved view and the user come first, and Reset goes back to it. A view or state that was saved before the column existed, and an adapter that brings the column later, leave it hidden. `decodeViewToken` takes the ids of such columns as `hidden`.
