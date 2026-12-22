---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
---

Group rows render one label cell that spans the columns, plus a cell only for each column with an aggregate. The label stays in view while the grid scrolls sideways.

- `renderGroupRow(context)` replaces the content of a group row. **`GroupRowRenderContext` changed:** it now has the group's `path`, `label`, counts, `aggregates`, `meta`, `status`, `toggleProps`, `checkboxProps` and `columnCells`, instead of `api` and `row`. Group selection members are inert until group selection lands.
- **Changed:** the default label is "Status: open" with "3 items"; the toggle is named "Show Status open" / "Hide Status open". New message keys: `bmesh.group.label`, `bmesh.group.empty`, `bmesh.group.select`.
- **Changed:** `InMemoryAdapter` sorts groups by key, follows `GroupClause.direction`, and puts empty keys last in both directions. Groups used to come in first-seen order. `setGroupBy` now applies a change of direction alone.
- Up and Down pass through a group row and keep the column. Left on a collapsed group goes to its parent. `api.focusCell` accepts group rows.
- `api.events.groupContextMenu` and the `group` target of `useContextMenuState`. `BMeshContextMenu` offers Show/Hide for a group. **Code that switches on `OpenContextMenu.target` must handle `group`.**
- Adapters may push `group-update` patches (`LivePatch`). They repaint one group row without a request. A refresh repaints only the groups that changed.
- `aria-rowcount` of a grouped grid counts display rows, not leaves, and is -1 while a size is unknown.
- The first rows of a grid appear one frame earlier.
