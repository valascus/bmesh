---
title: Group tree
summary: The pure group tree behind v2 grouping — paged group nodes, per-level expansion with O(1) expand-all, group-update patches and the slot index space.
group: reference
order: 34
---

Every grouped grid runs on this tree. `@bmesh/core` also exports it on its own: it is pure and
framework-free, with no timers and no adapter calls. The fetch policy asks it which blocks a window
needs, fetches them, and feeds the responses back.

## In a grid

```ts
api.toggleGroup(groupId);
api.expandAllGroups(); // or one 0-based level: expandAllGroups(0)
api.collapseAllGroups();
api.setGroupExpansion([groupId]); // exactly these groups
```

`expandAllGroups` takes constant time whatever the number of groups, because only the groups in the
window load. A group the user closes afterwards stays closed through refreshes and scrolling. Changing
`groupBy` ends expand-all.

`getState()` saves `expandedGroups` as before. While a level is expanded by default it also has
`expansionDefaults` and `collapsedGroups`, so a saved expand-all view opens the same way.

## Child rows

An adapter that implements `getChildren(parentId, { signal })` turns child (tree) rows on, for
example the lines of a split item. A row is a parent when `adapter.childCount?.(row)`, or else
`row.childCount`, is above 0.

```ts
const adapter = Object.assign(new InMemoryAdapter({ rows, columns, getRowId }), {
  getChildren: async (parentId: string) => ok(linesOf(parentId)),
});
```

- The `ChildRowsApi` part of the grid api: `toggleChildren(parentId, expanded?)`,
  `retryChildren(parentId)`, `invalidateRow(rowId)` (drop the cached lines, and request them again
  if the parent is expanded) and `getChildRowsState(parentId)`, which returns a `ChildRowsState`.
- Lines are cached per parent (50 parents; expanded parents are never dropped). Sort and filter
  changes keep them. A refresh or invalidate requests the expanded ones again.
- Lines are `ChildRenderRow`s (`kind: "child"`) under the parent; a parent's data row has
  `tree: TreeInfo`. Lines are not selected, summed, counted or exported. They sit inside the
  parent's slot, so block ranges stay in server offsets and the row in view stays put.
- In React the first non-system column gets the chevron. Right and Left on that cell expand and
  collapse, Enter toggles, and Left on a line goes to its parent. A status row shows loading, "No
  lines" or the error with "Try again"; `renderChildRowsStatus` replaces the loading and error
  content.

## Group rows

A group row has one label cell that spans the columns, plus one cell for each column that has an
aggregate. The label ("Status: open", "3 items") stays in view while the grid scrolls sideways.
Moving up or down through a group row keeps the column you came from. Enter toggles the group, Right
expands it, Left collapses it and then goes to the parent group.

`renderGroupRow` on `<BMesh>` or `<BMesh.Body>` replaces the content of the label cell. Its
`GroupRowRenderContext` has the `path`, `label`, `rowCount`, `aggregates`, `meta`, `expanded` and
`status` of the group, `toggleProps` for a custom toggle, and `columnCells` for subtotals:

```tsx
const renderGroupRow = (group: GroupRowRenderContext<Row>) => (
  <>
    <button type="button" {...group.toggleProps}>
      {group.label} ({group.rowCount})
    </button>
    {group.columnCells((columnId, value) =>
      columnId === "amount" && value != null ? <strong>{String(value)}</strong> : null,
    )}
  </>
);
```

Pass a stable function: a new one repaints every group row. Call `columnCells` while the renderer
runs, not from a component it returns. `selection`, `toggleSelection` and `checkboxProps` are inert
until group selection lands.

An adapter that pushes patches (`LivePatch`) can send a `group-update` with new counts, aggregates or
meta. Only that group row repaints, and nothing collapses. When `rowCount` grows, an open group loads
its new rows; blocks that are full are not requested again. A refresh also repaints only the groups
that changed.

`api.events.groupContextMenu` fires for a context menu on a group row, by pointer or keyboard, with the
group id as `rowId`. `useContextMenuState` reports it as `{ target: "group", rowId, anchor }`.

`aria-rowcount` of a grouped grid counts the rows on display, and is -1 while the size of any group on
display is unknown.

## Unloaded slots

A slot whose block is not loaded is a render row of kind `placeholder` (`PlaceholderRenderRow`), with
`state` `"loading"` or `"error"`. It cannot be selected. If it has the focus, the focus moves to the
row that lands there. A failed block shows the inline "Try again" row and waits for `api.retry()`.

## On its own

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

Server order is kept. The in-memory adapter sorts groups with `compareGroupKeys`, by `GroupClause.direction`, with empty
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
  includes collapsed or count-0 nodes. `windowBlocks(first, last)` lists every block behind the
  window in any state (`GroupTreeWindowBlock`), for pinning and error scoping.
- `getChildrenWindow` and `getParentPath` read resident children and leaves.

## Accessibility (INV-18)

`groupTreeAriaRowIndex(displayIndex, { h, d, k })` is `h + d + k + 1 + displayIndex`.
`tree.ariaRowCount(bands)` takes `GroupTreeAriaBands` and returns `h + d + k + size + f`. It
returns -1 while any count is unknown, a loading row is shown, or a held row's block is not loaded.
