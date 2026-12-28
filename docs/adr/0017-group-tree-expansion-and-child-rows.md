# Group tree, expansion by level, and child rows

Status: Accepted (2026-12-23, phase P4). Amends ADR-0003 and ADR-0007 where they speak of groups. Source: the master plan D-9, D-25, D-20 (subtotals), §7.2, §7.9 with DV-04-1 to 50. Lines under a row are an option (`childRows()`), accepted by the owner's rule that a grid does not carry what it does not use.

The first grid kept its open groups as a list of ids, dropped from that list whatever an answer did not contain, and cut a group off at 500 rows. So a refresh could close groups, an evicted block could lose an open one, and the end of a large group was not there. Expand-all wrote every id into the list. Finance also saves per level whether groups are open, which one list cannot say.

## Decision

### Groups are a tree of nodes with paged children

- A node is known by its **path** (field and value of each level), not by the id an adapter gives it. The id stays public and opaque: `toggleGroup`, `rowId` and saved states use it.
- The children of every node are paged in blocks like the rows of a flat view, through the same code: the same rules for late answers, failures, refreshes and the end of a list (ADR-0016). There is no limit of 500.
- A group that is collapsed takes one row of the index space. An open one takes one row and its children, or a loading row while their number is not known. The size of the whole is therefore known or honestly not known: `aria-rowcount` is -1 until it is.
- Empty groups, and those the server marks as not real, keep their place in the server's order and are never drawn.

### Open and closed is a default per level, plus exceptions

- `expansionDefaults` says per level whether groups are open; the last entry holds for all deeper levels. What the user opens or closes is an exception to it. Expand-all changes the defaults and clears the exceptions: it costs the same for ten groups and for ten thousand, and asks only for what is on screen.
- An exception outlives a refresh, an eviction and a group that goes and comes back. A change of `groupBy` drops the exceptions and defaults from the lowest changed level down.

### What the grid does not do itself

- Order, membership and sums of groups are the adapter's. A live value is shown in the rows on screen at once. The groups are read again when the view names the field, at most once a second (ADR-0003); an adapter that knows better sends a `group-update`.
- `Adapter.getGroupChildren` is optional. Without it the grid asks `getRows` with a scoped query, so a wrapper that only forwards `getRows` keeps working.

### Lines under a row are not groups

- A row can have child rows (`kind: "child"`), read when it is opened (`Adapter.getChildren`), kept for 50 parents. They live inside the place of their parent, so the offsets of the rows stay those of the server.
- They are never part of the query, the selection, counts or totals.

## Rejected

- **A list of open ids, pruned by each answer**: it forgets what the user did.
- **One default for all levels**: it cannot hold the saved views of finance. It is the case of a list with one entry.
- **Groups flattened by the server**: every opening would be a new list, and the position of the user would be lost.
- **Child rows as a last level of grouping**: they would be counted, summed and selected.

## Consequences

- Opening and closing keeps the first visible row in place, and focus goes to the group that now stands for a row it hides.
- The number of rows of a view with groups that were not loaded is a lower bound; scrolling to the end of an expand-all can grow it.
- Opening a group draws the rows on screen in one commit. That costs at most 60 ms of work at 4x throttle and 1.15 times the reference build (council budgets r8, Z1); twice the time of plain DOM stays the target and is just missed (2.1). What is left is mostly React creating the cells.
- Rows kept on top come through the seam of the child rows (DV-12-35). The tree has nothing of its own for them (DV-04-51).

## Note, 2026-12-28: a group means its rows

A group said 1 and opened with 2 rows, or was ticked and acted on others: the bucket, the path, the membership of a row and the filters each read a value in their own way.

- **One key per field**, `groupKeyReader`: the value that a filter compares (`filterValue`), in one form for all values that are equal to it. An amount is a number, or decimal text with more digits than a number has. A date is the day and the hour that the cell shows, as text, also at midnight: a filter reads the day alone as every hour of it.
- **The path has the key, `GroupRow.key` what the user sees**: the value of the first row. The id of a group in memory is made of its key, so it does not change with the order of the rows. A date with a year that has not four digits is its own key, as a `Date`.
- **The keys of a server** go back exactly as they came.
- **Not every group can be said by equality.** `pathMisfit` is the one check, for each level of the path: the grid sends nothing then, refuses the tick, and opens the group only with children that the adapter brings itself. An adapter declares it with `grouping.pathIsFilter: false`.
- **`getGroupChildren` is asked for cursor pages too**, in place of the filter and with as many requests. Its type stays the one of offsets by default, so that adapters with offsets need no change.
- **A key may read other fields** (`normaliseGroupKey(field, value, row)`). Only who has the function knows when it changed: the adapter sends the value of the group's field once more, as `InMemoryAdapter` does.
- **A count is not exact** while a ticked row has a path that fits no group that the adapter sent, beside a ticked group: an adapter that forwards only `getRows` has other keys than the values of its rows.

Rejected: to group a date by its day alone (moments of one day that a column shows with their hour would be one group); to count each transformed key as "may read every field" (each new value of any field would read the groups again); a filter other than `eq` for the path (servers know `eq`); to compare the keys of a row in every grid at each patch (150 B for what one adapter knows); to read group ids and rules of before this change (nothing was published).

## Note, 2026-12-28

A group whose children come in cursor pages ends where its last page ends, whatever its count says, as a flat list with cursors does (ADR-0016). The count can have a row that came above the pages that were read, and none of them has it: its place would load for ever. The group row goes on showing the count of the server.

A group that a push has emptied takes no place, so no row names the block it is in. After a refresh or an invalidate its block is looked at only when its list has been read again and counts more rows than its groups on display have; without counts, always. A server may keep a thousand such entries, so there are at most four of these looks between two causes (a scroll, an expansion, a refresh), one after another, each one request long. Rejected: to read every such block (100 requests for 990 emptied groups), and to read the first one and then the next (as many, one by one, when the server keeps the entries).
