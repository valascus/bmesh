# Column groups: a second header row

Status: Accepted (2026-12-28). Question O1 of [the API plan](../plans/api-plan.md).

An app names groups of columns, and a row above the column headers spans each group: "Bank" over date, reference and amount, "Ledger" over the next three.

## Decision

- **An opt-in import.** `columnGroups([{ id, header, columns }])` of `@bmesh/react` makes the value of the option `columnGroups` of `createGrid` and `useGridApi`. The value brings the code that draws it: core and the header only ask the snapshot for it. A group is how the grid shows its columns and no fact of the adapter (ADR-0008), so it is in no query, state, view, URL or copy.
- **Two levels.** `columns` is a list of column ids. A later level can widen that type to groups; nothing here pretends to draw one.
- **No column loses a freedom.** Groups follow from the layout, never the reverse. A header spans each unbroken run of the visible columns of its group, and a pinned zone ends a run. Columns that stand apart get the header again over each run. A group without a visible column has no header, and without any header there is no row.
- **A column without a group keeps its header where it is**, with an empty place above. We did not let it take both rows: each cell would need a place outside of its row, `aria-rowspan` in a grid is read by few screen readers, and a header would change its height when a neighbour is hidden. The line under each group says what belongs together.
- **It follows its prop like `messages`.** An equal value costs nothing, no change reads rows (INV-1). A new `renderLabel` alone is taken over without a publication of the grid. Unknown ids, and a column in two groups (the first counts), warn once in development.
- **All group headers are drawn, also those out of view.** There are at most as many as columns, they do not change with a scroll, and the keys can go to each. So a sideways scroll renders none of them.
- **The label stays in view inside of its group.** `position: sticky` cannot do it: nothing scrolls the header, a transform moves it. The label moves the other way by the same scroll timeline, or by the same variable where there is none (D-5), so no script runs for it. At the end of its group it is cut off there, and not pushed out: its first letters stay.
- **One `.bmesh-header`.** With groups it is a `rowgroup` that holds both rows, so the geometry, the sticky place and the themes go on with one box. Without them the DOM is what it was.
- **Screen readers.** The groups are the first row: `columnheader` with `aria-colindex` and `aria-colspan`. `aria-rowcount` and each later `aria-rowindex` grow by one, also of new items, pinned rows and the footer.
- **Keys (INV-12).** The first tab stop stays the first column header. ArrowUp goes from it to its group; left, right, Home and End go from group to group; ArrowDown and PageDown go to the first column of the group that is in view. Enter and a click do nothing. The menus stay with the columns.
- **Print** shows the row. CSV and copy stay as they are. The Excel builder takes the names by an option, `columnGroups`: a merged cell per run.

## Rejected

- `group: "Bank"` on each column: a fact of presentation spread over the columns, with no place for the order, the label or an id.
- Nested column definitions, as other grids have: the order of the columns would be that of the tree, and moving one out of its group would be refused or would change the definition.
- Keeping the columns of a group together. A user who moves a column means it.
- A setter `api.setColumnGroups`. Nobody asked for one; the prop follows.
- Measuring each label, to push it out at the end of its group: a layout read for each change of a width.

## Consequences

- A grid without the option pays for four questions to the snapshot: which rows are above, does the header have a row
  more, is this key one of its own, and which header is the first of a column. The value of the option answers them
  itself, so the base holds no code for groups: 63 B gzip, as the mean over shifted blocks; one measurement moves by
  more than that, because a minifier names its variables anew.
- The header of a group has the id of its run (`bmesh:group:bank:0`) where a column has its own, in
  `data-bmesh-column-id`. So the focus finds it as it finds any header. `bmesh:` ids are ours, as that of the
  checkbox column. A rule or a test for the headers of columns alone goes by `.bmesh-header-cell`.
- Any code that takes the header row for the first row of the grid must ask `rowsAboveOf(snapshot)` of `@bmesh/core/internal`.
- `GridApi.getLayout().header` covers both rows.
- When the option comes to a running grid, or goes, React makes the header anew: an open column menu closes, the focus
  in the header falls to the page and a resize is lost. The same element for every grid would change the DOM of those
  without groups. The way out is `columnGroups([])` from the start, which the docs name and a test holds.
