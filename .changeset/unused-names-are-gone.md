---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/adapter-kit": minor
"@bmesh/editing": patch
---

Names that did nothing, or that another name already covered, are removed.

- Options without an effect: `sortDebounceMs`, `gapPolicy`, `maxCachedRanges`. Delete them.
- `refetch()`: call `refresh({ mode: "reset" })`, which it was.
- `GroupPathKey`: use `PathKey`.
- Capabilities that nothing read: `dottedPaths`, `liveUpdates`, `mutations` (and `MutationCapabilities`),
  `aggregations.totalsDelivery`, `selectionSearchAndParams`, `projection`; `Query.projection` and the
  `projection` option of `canonicalQueryKey` with it. Delete them from your adapter.
- `attachDraftSource` of the edit seams: keep rows from eviction with `blockCache.retained`. `DraftSource` is
  exported by `@bmesh/editing` only.

**Saved states of version 1 and 2 are no longer read.** `applyState` and `deserializeState` return a
`validation` error that names the version, and an `initialState` of such a version is ignored with a console
warning. A state of the current version loads as before. `GridStateV1`, `GridStateV2`, `migrateGridState`,
`WithSavedSelection`, `GridStateSelection` and `LegacyGridStateSelection` are removed, and so are the old
selection forms: `{ kind: "explicit", rowIds }` is now `Sel.serialize(Sel.fromIds(rowIds))`. If you still store
version 1 or 2 states, load and save each of them once with the release before this one.
