---
"@bmesh/core": minor
---

`viewState({ defaults })` says what the default view has besides the columns as they are defined: `sort`, `groupBy` and `filters`. The grid opens with it when there is no `initial`, and `getDefaultViewState()`, `resetViewState()` and `isDirty` of `useViewState` know it, so a page with a sort of its own does not look changed when it opens.
