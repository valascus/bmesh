---
"@bmesh/core": minor
"@bmesh/react": minor
---

Add view state (ADR-0023): the `ViewState` saved-view model (column layout,
sort, groupBy, column filters), `diffViewState`, `encodeViewState` /
`decodeViewState`, and the additive `GridApi` methods `getViewState`,
`getDefaultViewState`, `applyViewState` (one atomic partial `applyState`,
no-op when unchanged, unknown refs reported or rejected), `resetViewState`
and `subscribeViewState`. `@bmesh/react` adds the `useViewState` hook
(`viewState`, `defaultViewState`, `isDirty`, `apply`, `reset`).
