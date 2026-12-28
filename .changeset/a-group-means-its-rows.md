---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
"@bmesh/adapter-kit": minor
---

A group means its rows: its count, the rows that open under it, and the rows that a tick selects, reads and exports are the same ones. Before, a group could say 1 and open with 2 rows, or act on other rows than it counted: for `1.0` and `1.00`, for `A` and `a` under a `filterValue`, for `1` and `"1"`, and for equal `Date`s, which were a group each.

- **`InMemoryAdapter` groups by the value that its filter compares**: `filterValue` when the column has one, an amount by its value, a date by the day and the hour that the cell shows. The label stays the value of the first row (`GroupRow.key`); the last part of `path` has the key, and the id of the group is made of it.
- **When a field changes that only `filterValue` reads**, the counts, the groups and the selection follow.
- **A group that no filter can say** is not ticked, and nothing is sent for it: its key is an object, `eq` is not an operator of the column or the adapter, or the adapter declares the new `grouping.pathIsFilter: false`. It still opens when the adapter brings its rows, inline or by `getGroupChildren`. Else it stays closed, `GroupRenderRow.whyClosed` has the reason, and its arrow and checkbox say so.
- **`getGroupChildren` is called for cursor pages too**, in place of the filter. An adapter with cursor pages that has it gets a `CursorRange`: `GroupChildrenRequest<Row, CursorRange>`.
- `normaliseGroupKey(field, value, row)` gets the row, `canSelectGroups(api, path)` tells about one group, `GroupRowRenderContext` has `canExpand`, and the words `bmesh.group.locked` and `bmesh.selection.noGroup` are new.
- `groupContract` of `@bmesh/core/testing` checks an adapter with your own rows; `adapterContract` checks it with its own.

**What to do:**

- An adapter that groups without `getGroupChildren` or inline children has to declare `eq`, because its groups open with it: in `capabilities.filtering`, and in the `filterOperators` of a column that lists them.
- An adapter around another one forwards `normaliseGroupKey`.
- An adapter with cursor pages whose `getGroupChildren` reads offsets reads the cursor now, or leaves the method out.
- An `InMemoryAdapter` group of a bigint has its text in `path`, and one of a date the day and the hour as text. A server in the same process may still send a bigint or a `Date`.
