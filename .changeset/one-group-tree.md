---
"@bmesh/core": minor
---

`createGroupTree` returns the tree that every grouped grid runs on, without the layer that only it had. Removed: `getNode`, `setRootCounts` (use `setNodeCounts(ROOT_PATH_KEY, …)`), `windowDemand` (use `windowBlocks` and its `state`), `getChildrenWindow`, `getParentPath` and `rowMoved` (use `slotOfRow`), `retry`, `subscribe`, `subscribeGroup`, `ariaRowIndex` (use `groupTreeAriaRowIndex`), `setHeldRows`, the options `expansionDefaults` and `isSentinel`, and the types `GroupTreeNode`, `GroupTreeBlockDemand`, `GroupTreePatchResult` and `GroupTreeRowMove`. `applyPatch` returns whether the group was loaded. Grids behave as before; every bundle with `createGrid` is about 0.5 KB smaller.
