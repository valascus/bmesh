---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/multi-grid": minor
---

Views are complete, and applied in one step.

- `applyViewState` takes at most one request and one publication, and changes nothing when the view is refused. It returns `{ applied, dropped, ignored }`, also as the event `api.events.viewApplied`. A dropped filter has `widensResult: true`: tell the user that they see more rows than the view promised.
- Use `applied` as the baseline of a dirty marker: `diffViewState(applied, api.getViewState())` is empty until the user changes something, also when the view lacked new columns or came back from JSON.
- A view now has the default expansion of groups, the filter slots `user` and `quick:*` (not those set with the new `{ persist: false }`), computed columns and density. System columns are no longer part of it, and keep their place, width and pin.
- Column widths can be `"auto"`: measured once from the header and the first rows (`viewState({ autoWidth: { min, max, measure } })`). `GridState.columns.widths` is `number | "auto"`.
- `decodeViewState` migrates version 0 (the view part of a saved `GridState`); a newer version is an error that says so.
- `ViewStateChange.origin` can be `"link"`. A linked grid takes the columns of a view as one change.
- New in `@bmesh/react`: `createLocalStorageViewStorage(key)` and `usePersistedViewState(storage, value)`. With `viewState({ initial: storage.load })` the grid opens with the stored view, and its first request has it.
- Fixed: `applyState` refused a sort by a column whose id is not its field.
