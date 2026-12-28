---
title: Selection
summary: Row selection over loaded and unloaded rows — ids, select-all with exceptions, whole groups, query-change policies, counts with precision, and the `Sel.*` algebra behind it.
group: reference
order: 33
---

## In the grid

`useGridApi` grids select rows out of the box; its `selectionPolicy` option sets the policy. For
`createGrid`, selection is a model you pass in. A grid without it bundles no selection code and selects
nothing: `setSelection`, `selectAllMatching`, `selectRows`, `deselectRows` and `clearSelection` return
an error. The last three also say it once on the console (`option-missing`, see
`diagnostics.subscribeWarnings`):

```ts
import { createGrid, scopedSelection } from "@bmesh/core";

const grid = createGrid({
  adapter,
  getRowId,
  selection: scopedSelection({ onQueryChange: "follow" }), // a `SelectionModel`
});

grid.selectRows(["item-7", "item-900"]); // loaded or not
grid.selectAllMatching(); // every row of the current query, O(1)
grid.deselectRows(["item-7"]); // … except this one
grid.getSelectionCount(); // { value: 1199, precision: "exact" }
```

| Member                                                | What it does                                                                                                                                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getSelection()` / `setSelection(s)`                  | The `Selection` value. A select-all or group rule must use the active filter and grouping.                                                                                               |
| `selectRows(ids, options?)`, `deselectRows(ids)`      | Changes these rows only. `SelectRowsOptions`: `replace` clears first, `anchorId` sets the Shift-range anchor.                                                                            |
| `selectAllMatching()`, `clearSelection()`             | Everything / nothing.                                                                                                                                                                    |
| `isRowSelected(id)`                                   | Effective state of a row.                                                                                                                                                                |
| `getSelectionCount()`                                 | `SelectionCount`: `{ value, precision }`. Say "About N" for `approximate`; omit the number for `unknown`.                                                                                |
| `getSelectedRows()`                                   | `{ rows, missingIds }` of the ticked ids. The rows are kept fresh by fetches and patches and are never evicted. `missingIds` were never loaded, or only an out-of-date copy of them was. |
| `setSelectionPolicy(p)` / `getSelectionPolicy()`      | Merges into the policy; the default is `defaultSelectionPolicy`.                                                                                                                         |
| `setCellRanges(ranges)`                               | Cell ranges are separate from the row selection (`snapshot.cellRanges`, event `cellRangesChange` with a `CellRangesChangeEvent`).                                                        |
| `events.selectionChange`                              | The selected rows changed.                                                                                                                                                               |
| `events.selectionNarrowed` (`SelectionNarrowedEvent`) | A part of the selection was dropped (`dropped`): by a query change, or `reason`.                                                                                                         |
| `events.selectionPruned` (`SelectionPrunedEvent`)     | Ticked `ids` that no longer exist.                                                                                                                                                       |

A toggle of a loaded row publishes one snapshot and sends no request. In a grouped view, ids that are not
loaded are looked up once to find their group; `snapshot.selectionResolving` is set meanwhile, group
checkboxes should be disabled, and `toggleGroupSelection` returns an error. `snapshot.selectionAnchorId` is the row a
Shift-range starts from.

The functions below are separate imports, so an app that does not use them does not bundle them:

```ts
import {
  getSelectionSummary,
  materialiseSelection,
  peekSelectionSummary,
  toggleGroupSelection,
} from "@bmesh/core";

// The rows, for an action that needs them. Never a truncated list.
const result = await materialiseSelection(grid, { limit: 5000 });
if (result.status === "over-limit") toast(`Select at most ${result.limit} rows`);

// Bulk bar: count, rows hidden by the filter, and sums.
const aggregations = [
  { field: "amount", function: "sum", as: "amount", by: ["side", "currency"] },
] as const;
const summary = await getSelectionSummary(grid, { aggregations });
const shownMeanwhile = peekSelectionSummary(grid, { aggregations }); // { summary, stale }

// A group's checkbox; `groupId` is the row id of the group row.
toggleGroupSelection(grid, groupId);
```

- `materialiseSelection` (`MaterialiseOptions` → `MaterialiseResult`) reads up to `limit + 1` rows, in
  pages when the server has a maximum, and prunes ticked ids that no longer exist.
- **The id of a row has to stay the same for as long as the row exists.** A row that gets another id by a live
  change is a new row for the selection: its tick is gone, and under a select-all it is selected like any other,
  also when it was left out before. No other row gets its mark. When a row that is not loaded loses its tick
  this way, or its place outside a select-all, `events.selectionNarrowed` names it with `reason: "new-id"`.
- `getSelectionSummary` (`SelectionSummaryOptions`) sums ticked rows the grid holds exactly, and
  updates by the changed row on a toggle. Anything else needs the adapter's `summariseSelection`;
  without it the result is an error, never a partial sum.

### Checkbox column

```tsx
import { selectionColumn, useGridApi, type SelectionColumnOptions } from "@bmesh/react";

const api = useGridApi({
  adapter,
  getRowId,
  columns: [selectionColumn()],
  interaction: { rowName: (row) => row.id },
});
```

`selectionColumn(options?)` is an import of its own: a grid without it does not bundle it. The column is
pinned to the start, 40 px wide and always the first one there. It is in no view, copy or export, and it
cannot be sorted, moved, resized or hidden from the menu. Its id is `SELECTION_COLUMN_ID`. It needs the
header of the grid: `<BMesh>`, or `<BMesh.Header>` among the parts.

| `SelectionColumnOptions` | Default      | What it does                                                         |
| ------------------------ | ------------ | -------------------------------------------------------------------- |
| `header`                 | `"checkbox"` | `"none"` leaves out the checkbox for all rows; the cell keeps a name |
| `width`                  | `40`         | Width in px                                                          |
| `pin`                    | `"start"`    | `"end"` pins it to the other side, before the other columns there    |

- **Rows.** A click on the box or anywhere in its cell, or Space on any cell of the row, ticks the row.
  Shift+click and Shift+Space take the range. Neither opens the row. Child rows and detail rows have no
  checkbox. Screen readers hear "Select" and the name from `interaction.rowName`.
- **Header.** It stands for every row that matches the query, loaded or not. Rows that were ticked one by one
  show as partial, also when they are all the rows there are. A click on a partial box selects all. With no
  matching rows it is disabled. When the grid cannot select all rows (no `selectAllAcrossPages`, or a
  search that the adapter runs), the box is called "Select the loaded rows" and does that: all rows the
  grid holds, also those that are not on screen. Ctrl+A takes the same ones. During a search that the adapter
  runs, or with `params`, the grid says it in words (`grid.selectLoadedOnly`, "Rows that are not loaded cannot be
  selected now"): as the title of the header box, after the number of rows that a screen reader
  hears when the loaded rows are all taken, and in the banner in place of its button. A banner of your own has
  `canSelectAll: false` for it.
- **Groups.** Group rows get a checkbox for all their rows, loaded or not. A click on a partial one follows
  `SelectionPolicy.groupToggleFromPartial`. It is `aria-disabled`, with the reason as its title, while the
  groups of ticked rows are read and while `canSelectGroups(api, path)` is an error: a search that the adapter
  runs cannot be part of a selection of whole groups, and neither can a group that
  [no filter finds](../adapters/#a-group-means-its-rows).
- **Rules of the app.** `interaction.isRowSelectable` is asked at each click and key, and the boxes follow
  when you pass another function, `rowName` too.
- **Test ids.** `getTestId` is asked for `select-all` and `row-<index>-checkbox`.
- **Words.** `bmesh.selection.*`, `bmesh.group.select`, `grid.selectAllMatching` and
  `grid.rowNameFallback` in the messages.

### What the adapter provides

All members are optional. `InMemoryAdapter` implements them all.

| Adapter member                         | Used for                                                                                                    | Without it                                                                  |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `countSelection`                       | One exact count when the view cannot tell it, for example after a filter change, a refresh or a live insert | The count stays `approximate`                                               |
| `summariseSelection`                   | Summaries of select-all, groups and rows that are not loaded                                                | `getSelectionSummary` returns an error for those                            |
| `matches`                              | `hiddenCount`                                                                                               | `hiddenCount` is `undefined`                                                |
| `getRowIds`                            | Ids of rows that are not loaded, for a Shift-range                                                          | The rows themselves are read; a cursor view ends the range at the first gap |
| `normaliseGroupKey(field, value, row)` | The group of a selected row, when group keys differ from values. It may read other fields of the row        | The raw row value is the key                                                |
| `capabilities.exportSelectionFilter`   | Exporting a selection with whole groups                                                                     | That export is refused; other selections still export                       |

### Rows for an action

`materialiseSelection(api, { limit })` gives exactly the selected rows, or an error. An `adapter` error says that rows
came, went or moved while they were read, twice in a row: let the user try again. While a Shift-range is being read it
is a `validation` error, and so is an export of the selection. An adapter without `capabilities.maxPageSize` answers with
one page, which always fits.

These are the rows as they are saved. A value of [cell editing](../editing/) that is not saved yet is not in
them, and a bulk action works without it: check `session.getEditing()` first.

### Shift-range

```ts
import { selectRange } from "@bmesh/core";

void selectRange(api, rowId); // what Shift+click, Shift+Space and Shift+Enter do
```

`selectRange(api, rowId, options?)` selects from the anchor (the last row that was toggled) to `rowId`, as
`SelectionPolicy.rangeMode` says:

- `"toggle-to-target"` (default): the whole range takes the opposite of the state of `rowId`, which becomes the next anchor.
- `"replace-layer"`: the last range from the same anchor is undone and this one selected. The anchor stays, so a second
  Shift+click shrinks or grows the range.

Rows that are loaded are selected before the function returns. For the others the grid asks the adapter; meanwhile
`snapshot.rangeResolving` is `true`, and the toolbar disables its bulk actions. Group headers, collapsed groups, detail
rows and child rows add nothing. A range has at most `limit` rows (default 1,000; `interaction.rangeLimit` for the
gestures), the ones nearest to the anchor.

`events.rangeSelect` (`RangeSelectEvent`) tells how it ended, with the `RangeResult`:

| `result.status`  | Meaning                                                                                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"ok"`           | `count` rows. `capped` when it is shorter than asked for; `reason` (`RangeCapReason`) is `"limit"` or `"unloaded"`: rows that the adapter cannot read. Tell the user. |
| `"stale-anchor"` | The query changed since the anchor was set, or its row is not on display any more: only `rowId` was toggled.                                                          |
| `"error"`        | Nothing was selected: a request failed, or the rows changed while they were being read. The same gesture can be made again.                                           |

A newer gesture, Escape or `cancelRange(api)`, a query change, `stop()` and `destroy()` give a range up; there is no event
then. After 30 seconds without an answer it is an error.

A range is what was between its ends when the gesture was made. Rows that are deleted while it is read are left out. When any
other live patch names a row in it, or the adapter invalidates, nothing is selected: the grid cannot know what was there. A
`cell-update` of a field that the query does not use is harmless; prefer it to a `row-update` on busy grids.

`resolveRange(api, anchor, focus, options?)` (`ResolveRangeOptions`) gives the ids alone. Its ends are `RangeEndpoint`s, from
`rangeEndpoint(api, rowId)`.

### Saved states

Give the adapter a `sourceId` that names its data (the dataset, tenant or entity) and stays the same after a reload:
a saved select-all, or whole groups, is restored only over the same source. Without it a saved select-all is not
restored after a reload, and `events.selectionNarrowed` says so with `reason: "other-source"`. Ticked ids always come back.

`getState().selection` is a `SerializedSelection`, and `applyState` and `initialState` take that form
alone: `Sel.serialize(Sel.fromIds(ids))` preselects rows by id. A saved
select-all is dropped when the adapter cannot select across pages, and saved group rules when the
grouping differs. Cell ranges and the anchor are not saved.

### Migrating from the explicit / all-matching model

**If you call `createGrid` yourself and select rows, add `selection: scopedSelection()` to its options.**
Without it the grid selects nothing. `useGridApi` adds it by itself.

| Before                                             | Now                                                        |
| -------------------------------------------------- | ---------------------------------------------------------- |
| `setSelection({ kind: "explicit", rowIds })`       | `selectRows(ids, { replace: true })` or `Sel.fromIds(ids)` |
| `selection.kind === "all-matching"`                | `selection.base === "all"`                                 |
| `selection.rowIds` / `excludedRowIds`              | `selection.include` / `exclude` (maps keyed by id)         |
| `isRowSelected(selection, id)`                     | `api.isRowSelected(id)`                                    |
| `getSelectedRowCount(selection, total, precision)` | `api.getSelectionCount()`                                  |
| `serializeSelection` / `deserializeSelection`      | `Sel.serialize` / `Sel.deserialize`                        |
| `buildAllMatchingScope`                            | `api.selectAllMatching()`                                  |
| `selection.ranges`, `selection.rowAnchorId`        | `snapshot.cellRanges`, `snapshot.selectionAnchorId`        |

## The value

A `Selection` describes the selected rows without listing them:

- `base`: `"none"` or `"all"`. Select all is `base: "all"`, never a root rule.
- `scope`: a `QueryScope` (`filter`, `computedColumns`). The universe that `base` and the rules refer to.
  `search` and `params` are reserved: `Sel.toFilter` throws for a select-all or whole groups with them.
- `rules`: one `GroupRule` per ticked or unticked group, keyed by its `PathKey`.
- `include` / `exclude`: id exceptions with the parent path they were toggled under (`null` = unknown).
- `range`: the Shift-range layer for `rangeMode: "replace-layer"` (`SelectionRangeLayer`).

Precedence is **id exception → deepest rule → base**. Setting a rule deletes every rule and id entry
under it (I1), so no ordering is needed.

```ts
import { encodePathKey, Sel, type QueryScope } from "@bmesh/core";

const scope: QueryScope<Item> = { filter: activeOnly };
let s = Sel.empty(scope, ["currency"]);
const gbp = encodePathKey([{ field: "currency", value: "GBP" }]);

s = Sel.setGroup(s, { pathKey: gbp, rowCount: 120, dataVersion: 1 }, "all");
s = Sel.toggleRow(s, "item-7", gbp, false); // untick one row inside the ticked group

Sel.isSelected(s, "item-7", gbp); // false
Sel.triState(s, gbp); // "partial"
Sel.count(s, 500, 1); // { value: 119, precision: "exact" }
Sel.toFilter(s); // { kind: "expr", expr: … currency = GBP ∧ ¬ id-in [item-7] … }
```

## Group paths

`encodePathKey(path)` turns a `GroupPath` (a list of `GroupKey` `{ field, value }`) into an
injective `PathKey` string; `decodePathKey` reverses it. `null`, `""`, `"null"`, `NaN`, numbers
and numeric strings, booleans, dates (ISO) and the empty Guid all stay distinct. A key is a string
prefix of another exactly when it is an ancestor: `isAncestorKey`, `isSameOrAncestorKey`,
`ancestorOrSelfKeys`, `parentPathKey` and `pathKeyDepth` work on the encoded key. `ROOT_PATH_KEY` is
the empty path; `Sel.triState(s, ROOT_PATH_KEY)` is the header checkbox.

## Functions

| Function                                                                 | What it does                                                                                                                 |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `Sel.empty(scope, groupBy)` (alias `Sel.none`)                           | Nothing selected.                                                                                                            |
| `Sel.selectAll(s)` / `Sel.clear(s)`                                      | `base: "all"` / `"none"`; rules and ids cleared. O(1).                                                                       |
| `Sel.fromIds(ids)`                                                       | An ids-only selection.                                                                                                       |
| `Sel.toggleRow(s, id, parent, on)` (alias `Sel.setRow`)                  | One row; never inverts another (INV-6).                                                                                      |
| `Sel.setIds(s, refs, on)`                                                | The same for several rows (`SelectionIdRef`: `{ id, parent }`).                                                              |
| `Sel.setGroup(s, node, mode)`                                            | Whole-group rule (`SelectionGroupNode`), I1 + I2.                                                                            |
| `Sel.groupToggleTarget(s, path, behaviour)`                              | The mode a group click applies per `groupToggleFromPartial`.                                                                 |
| `Sel.applyRange(s, range, mode)`                                         | A resolved `SelectionRangeInput`: `toggle-to-target` or `replace-layer`.                                                     |
| `Sel.isSelected`, `Sel.effectiveMode`, `Sel.triState`, `Sel.headerState` | Reads.                                                                                                                       |
| `Sel.count(s, total, totalVersion)`                                      | `{ value, precision }`; `exact` only when every input shares one data version (INV-7).                                       |
| `Sel.toFilter(s)`                                                        | A `SelectionFilter` for exactly the selected rows (`id-in`, `not`, `false` nodes).                                           |
| `Sel.needsMaterialisation(s)`                                            | `false` for an ids-only selection.                                                                                           |
| `Sel.onQueryChange(s, changed, next, nextGroupBy, policy, repath)`       | The policy for a query change (below). Returns a `SelectionQueryChangeResult` with `dropped` parts (`SelectionDroppedPart`). |
| `Sel.refreshCounts`, `Sel.repathIds`                                     | Re-read rule counts, apply resolved paths; never change membership.                                                          |
| `Sel.removeIds`, `Sel.pruneMissing`                                      | Forget deleted ids; prune include ids `materialise` did not return.                                                          |
| `Sel.serialize` / `Sel.deserialize`                                      | `SerializedSelection` JSON form (no scope, no range layer).                                                                  |
| `unionSelections(a, b)`                                                  | App-level union (`SelectionUnion`): `empty`, `filter`, `ids` or `requires-materialisation`.                                  |

`SelectionIdEntry` is the `{ kind, path }` record of an id exception.

## Query-change policy

`SelectionPolicy.onQueryChange` is one `SelectionQueryMode` or a map per `SelectionPolicyFacet`
(`filter`, `search`, `params`, `groupBy`). A facet missing from the map uses `narrow`.

| Mode                 | filter / search / params                                           | groupBy                                        |
| -------------------- | ------------------------------------------------------------------ | ---------------------------------------------- |
| `follow`             | scope replaced; everything kept; count `approximate` until re-read | no rules: kept, ids re-pathed; rules: narrowed |
| `narrow`             | base, rules, range and exclude ids dropped; include ids kept       | same as `follow`                               |
| `clear`              | everything cleared                                                 | everything cleared                             |
| `clear-if-described` | cleared if `needsMaterialisation`, else kept                       | same as `follow`                               |

A groupBy change never widens a selection. Sort and computed-column changes drop only the range
layer. `Sel.policies` holds the council defaults: `library` (`narrow`), `itemsPage` (`follow`) and
`financePane` (`{ filter: "clear", params: "clear", search: "clear-if-described", groupBy: "narrow" }`,
`replace-layer`, `invert-stored`).

`TriState` is `"all" | "partial" | "none"`.
