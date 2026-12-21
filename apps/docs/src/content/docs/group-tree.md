---
title: Group tree
summary: The pure group tree behind v2 grouping — paged group nodes, per-level expansion with O(1) expand-all, group-update patches and the slot index space.
group: reference
order: 34
---

`@bmesh/core` exports a pure, framework-free group tree: no timers, no adapter calls. The fetch
policy asks it which blocks a window needs, fetches them, and feeds the responses back. Grid wiring
lands in a later phase; the module works on its own today.

```ts
import { ROOT_PATH_KEY, createGroupTree, encodePathKey } from "@bmesh/core";

const tree = createGroupTree<Row>({ groupBy: ["status"], getRowId: (row) => row.id });
tree.request(ROOT_PATH_KEY, 0, 1);
tree.resolveGroups(
  ROOT_PATH_KEY,
  0,
  1,
  [{ key: { field: "status", value: "open" }, rowCount: 120 }],
  {
    childCount: 1,
  },
);
tree.toggle(encodePathKey([{ field: "status", value: "open" }]), true);
tree.size(); // 121: the header plus 120 skeleton rows
tree.windowDemand(0, 40); // [{ scope: <open>, blockIndex: 0, state: "missing" }]
```

`createGroupTree` takes `CreateGroupTreeOptions`: `groupBy`, `getRowId`, `blockSize` (default 50),
`maxBlocks`, `retained`, `queryKey`, `expansion`, the view's `expansionDefaults` and `isSentinel`.
It returns a `GroupTree`. Its `cache` is a block cache of `GroupTreeEntry` values: a child group or
a data row.

## Nodes

`getNode(pathKey)` returns a `GroupTreeNode` snapshot: `path`, `level` (0 = top), `isLeafLevel`,
`rowCount` and `childCount` (both `null` while unknown), `aggregates`, `meta`, a
`GroupTreeNodeStatus` (`unloaded`, `loading`, `ready`, `stale` or `error`), `version` and
`dataVersion`.

- Feed group blocks with `resolveGroups(parent, blockIndex, epoch, children, info)`, where each
  child is a `GroupTreeNodeInput`.
- Feed leaf rows with `resolveRows`.
- `reject`, `abort`, `markAllStale`, `setQueryKey` and `evict` pass through to the cache.
- A node outlives the eviction of its parent's blocks.

Server order is kept. In-memory adapters sort groups with `compareGroupKeys`: ascending, with empty
keys (`null`, `undefined`, `""`, `NaN`) last.

## Expansion

`ExpansionState` is `{ defaults, exceptions }`. Each entry of `defaults` is an `ExpansionDefault`
(`"collapsed"` or `"expanded"`), one per level, and the last entry repeats for deeper levels.
`isExpandedIn(state, pathKey, level)` gives the rule: an exception inverts the level default.

- `expandAll()` and `collapseAll()` are O(1): they set every default and clear the exceptions.
  With a level argument, they change only that level.
- `toggle(pathKey)` never edits descendant exceptions.
- Exceptions survive refresh, eviction and node removal.
- `setGroupBy(groupBy, expansionDefaults?)` drops exceptions from the lowest changed level down
  and resets `defaults` from that level to the view's defaults (or `"collapsed"`), which ends
  expand-all.

## Patches and removal

`applyPatch` takes a `GroupUpdatePatch` (`kind: "group-update"`) and returns a
`GroupTreePatchResult`. The patch updates the counts, aggregates or meta and bumps the node's
`version`, which `subscribeGroup` listeners see. It never collapses the node or refetches its
children.

A `rowCount` of 0 removes the node from the index space and returns its path in `removed`, so
selection can emit `narrowed`. The node keeps its expansion exception. Groups that arrive with a
count of 0, or with `meta.sentinel: true` (the server sentinel), are never rendered, but they keep
their server offset so block ranges stay aligned.

`rowMoved(rowId)` returns a `GroupTreeRowMove`: the row's old group and the scopes to revalidate.
`retry(pathKey)` lists a node's failed blocks. Failed blocks are never demanded automatically.

## Index space

The size of a node's slot in its parent is:

| Node                                        | Rows                                                       |
| ------------------------------------------- | ---------------------------------------------------------- |
| removed (count 0)                           | 0                                                          |
| collapsed                                   | 1                                                          |
| expanded, leaf level                        | 1 + `rowCount` (1 + 1 while unknown), skeletons until load |
| expanded, non-leaf, `childCount` unknown    | 1 + 1 loading row                                          |
| expanded, non-leaf, `childCount` known      | 1 + the sum of the children's slots                        |
| expanded, all levels below default expanded | at least 1 + `childCount` + `rowCount` while children load |

A data row's slot is 1 row plus its expanded tree (child) rows (`setRowChildren`). A held
keep-on-top row's natural slot has 0 rows (`setHeldRows`).

- `locate(displayIndex)` returns a `GroupTreeDisplayRow`: a group header, a data row (with
  `childIndex` for tree rows), a placeholder keyed `${scope}#${offset}`, or a loading row.
  Lookups are O(depth · log n) over Fenwick prefix sums.
- `displayIndexOf(scope, offset)` and `displayIndexOfGroup(pathKey)` map back.
- `windowDemand(first, last)` returns the `GroupTreeBlockDemand` list that fills a window. It never
  includes collapsed or count-0 nodes.
- `getChildrenWindow` and `getParentPath` read resident children and leaves.

## Accessibility (INV-18)

`groupTreeAriaRowIndex(displayIndex, { h, d, k })` is `h + d + k + 1 + displayIndex`.
`tree.ariaRowCount(bands)` takes `GroupTreeAriaBands` and returns `h + d + k + size + f`. It
returns -1 while any count is unknown, a loading row is shown, or a held row's block is not loaded.
