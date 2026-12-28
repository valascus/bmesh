---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
"@bmesh/editing": minor
---

`@bmesh/core` keeps what an app and the author of an adapter use. Parts of the engine and what only the packages of
bmesh need are in the new entry `@bmesh/core/internal`, which promises nothing: it may change in any release.
Nothing is gone, only the import is another one:

- the block cache and its math (`createBlockCache`, `blocksForWindow` …; `BlockCachePolicy` and
  `DEFAULT_BLOCK_CACHE_POLICY` stay), the virtualizer (`createVirtualizer`, `createHeightModel`) and the group tree
  (`createGroupTree`, `isExpandedIn`, `groupTreeAriaRowIndex`)
- `createLifecycleMachine`, `lifecycleError`, `createDiagnostics` and the two detectors, `createRowStateChannel`
- what a shell attaches: `createGeometryHost`, `sameLayout`, `createDensityHost`, `createInteractionHost`,
  `resolveInteractionOptions`, `createEditSeams`, `attachedEditSeamsOf`. `geometryOf`, `densityOf`, `interactionOf` and
  `editSeamsOf` stay
- the helpers that no page showed, such as `formatGridMessage`, `normalizeColumns` and `measureText`

The type `GridApi` has no members that start with `_` any more; `InternalGridApi` of the internal entry has them. A
grid is the same object as before. `docs/public-names` lists the exported names of every entry.
