---
title: Keyboard, focus and interaction policy
summary: Interaction options (row click, context menu, Escape), the keyboard map, roving focus and the open row.
group: features
order: 5
---

## Interaction options

`InteractionOptions` is a per-grid option (`useGridApi({ interaction })`, compared structurally, so an
inline object recreated on every render costs nothing). Every field is optional; the library defaults
(D-22) are in `DEFAULT_INTERACTION_OPTIONS`, a `ResolvedInteractionOptions`.

```ts
import {
  DEFAULT_INTERACTION_OPTIONS,
  DEFAULT_INTERACTIVE_SELECTOR,
  type ContextMenuSelectionPolicy,
  type EscapePolicy,
  type InteractionOptions,
  type RowClickPolicy,
} from "@bmesh/core";

const interaction: InteractionOptions<Row> = {
  rowClick: "open", // RowClickPolicy: "open" | "replace" | "toggle" | "none" (default "replace")
  contextMenuSelection: "preserve", // ContextMenuSelectionPolicy (default "preserve")
  escape: "clear-range", // EscapePolicy (default "clear-range")
  rangeLimit: 1000,
  isRowLocked: (row) => row.status === "closed",
  isRowSelectable: (row) => row.status !== "draft",
  rowName: (row) => row.reference,
};
DEFAULT_INTERACTION_OPTIONS.escape; // "clear-range": what holds for an option that you leave out
```

| Option                 | Default                        | Behaviour                                                                                                                                          |
| ---------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rowClick`             | `"replace"`                    | `"open"` opens the row; `"replace"` selects it (Shift extends, Ctrl/Cmd toggles); `"toggle"` toggles; `"none"` does nothing.                       |
| `contextMenuSelection` | `"preserve"`                   | A right-click or the ContextMenu key never changes the selection. `"select-if-unselected"` selects an unselected row first.                        |
| `escape`               | `"clear-range"`                | Escape clears the cell range only, never the row selection. `"clear-range-then-selection"` clears rows on a second press; `"none"` ignores Escape. |
| `interactiveSelector`  | `DEFAULT_INTERACTIVE_SELECTOR` | Targets that never trigger a row click: `button, input, a, label, select, textarea, [data-bmesh-interactive]`.                                     |

`isRowSelectable: (row) => false` locks a row out: no click, no key and no checkbox changes it. A
select-all, a ticked group and a range over it still take it, because the server decides which rows those
are; filter the query to keep such rows out. The checkboxes are a column of their own, see
[Checkbox column](../selection/#checkbox-column).

### Locked rows

`isRowLocked: (row) => true` says that nobody can change this row now. Say it once, here:

- **Cells.** With `useCellEditing` of [`@bmesh/editing/react`](../editing/) no editor opens in such a row, and
  `editRejected` has the reason `"row-locked"`. An editor that is open closes when a live patch locks its row.
- **Row actions and the row menu.** An action wrapped in `unlessRowLocked` is not available, and says why. An
  action that only reads, such as "Open", goes without it. See
  [Locked rows](../actions-context-menu/#locked-rows).
- **Bulk actions do not ask it.** A selection can hold rows that the grid never read, so it cannot count the
  locked ones. The server decides.
- **Selection does not change.** `isRowSelectable` is the option for that.

The function is asked when it is needed, with the row as it is now, and the newest one counts: a new function on
each render reads nothing and draws nothing again. So let it depend on the row. When its answer changes for another
reason, a button that is on the screen shows that with its next render, and an act or a save asks again before it
runs. `isRowLocked(api, row)` of `@bmesh/react` gives the same answer to your own controls.
When the function throws, the row counts as locked, and the error is written to the console once.

## Keyboard map

The Grid element is **one tab stop**. Exactly one element inside it has `tabIndex=0`: the active
cell, initially the first header cell. Every other cell and every nested control (row-action
buttons, checkboxes, links) is `tabIndex=-1`. The controls that `renderDetail` draws are yours and keep their
own `tabIndex`: Tab goes from a row into its open detail row, and Tab and Shift+Tab leave it again. The controls
of every open detail row are stops of the page in their order, so Shift+Tab from after the grid comes to the
last of them first. A grid in a detail row has its own one tab stop. The header row is part of the navigation. One set of
listeners on the Grid element handles header and body keys.

| Key                               | Header cell                                                   | Data cell                                                                      | Group row                     |
| --------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------- |
| Tab / Shift+Tab                   | leave the grid                                                | leave the grid, or enter a detail row                                          | leave the grid                |
| Arrows                            | move (no wrap); Down enters the body                          | move; Up from the first row returns to the header                              | Left collapses, Right expands |
| Home / End, Ctrl/Cmd+Home/End     | first/last column; first/last cell                            | same                                                                           | same                          |
| PageUp / PageDown                 | —                                                             | ± `max(1, floor(viewport / rowHeight) − 2)` rows; an off-window row scrolls in | same                          |
| Enter                             | sort (Shift = multi-sort); select all on the selection column | edit → inner control → open row                                                | fold                          |
| F2                                | —                                                             | edit                                                                           | —                             |
| Space / Shift+Space / Shift+Enter | select all on the selection column                            | toggle row / range from the anchor                                             | toggle group selection        |
| Shift+navigation                  | —                                                             | extend the cell range                                                          | extend                        |
| Ctrl/Cmd+A, Ctrl/Cmd+C            | select all matching                                           | select all matching; copy                                                      | same                          |
| Escape                            | per `escape`                                                  | per `escape`                                                                   | per `escape`                  |
| Alt+ArrowDown                     | open the column menu                                          | —                                                                              | —                             |
| ContextMenu / Shift+F10           | header menu                                                   | row menu                                                                       | group menu                    |

### Cell ranges

A drag over cells, Shift+click and Shift with an arrow, Page, Home or End key make a rectangular range
(`snapshot.cellRanges`). Its first corner stays, the other one moves; Shift+click without a range starts at the
focused cell. With `rowClick: "replace"` a Shift+click selects the rows as well.

The press sets the range, a drag moves its other corner. It ends when the pointer is released, also outside of
the window, on Escape (which then does what `escape` says), and when the window loses the focus. The right button
starts no range and keeps the one that is there, for a menu that copies it.

With `copier: cellCopy()` a drag near an edge of the visible part of the body scrolls: rows and columns, at most 20
rows a second, and the rows are read as for any other scroll. Without it a drag ends at the rows on screen, because
a longer range could not be copied.

The range is cleared by a change of the query, `refresh({ mode: "reset" })`, `setAdapter()`, and a group that opens or
closes. It is cleared as well when the row or the column of a corner goes away.

When the rows change (live data, a plain refresh, an `applyPending()`), a copy must not take a row that nobody picked:

- It ends when a row that was not picked is between its corners, even a single one; when a corner is in another group;
  when the corners swapped order; and when a live change, or the user's own save, moved a corner past a picked row.
- It stays when only values change, when picked rows leave, when rows above or below it come, go or move, and when the
  same rows are read again.

With `deferredLive()` nothing ends it before `applyPending()`, which goes by the same rule. While the user drags, the
drag goes on. A range within one row goes with its row. A scroll does not clear a range: the rows of its corners stay
loaded as long as it is there.

With [column groups](../columns/#column-groups) there is a header row more. ArrowUp goes from a column header to its
group, Left, Right, Home and End go from group to group, and ArrowDown or PageDown goes to the first column of the
group that is in view. Enter does nothing there. The first tab stop stays the first column header.

Banner, empty, no-results and error rows are one-cell rows in the order: arrow down from the header
to reach them and press Enter to run their action (Try again, Clear filters). With more than one
control, Enter enters **widget mode**, and Escape leaves it. An open editor takes every key first.
`dir="rtl"` swaps Left and Right.

What `renderDetail` draws is yours. Whatever has the focus in a detail row (a link, a button, a field, an element
with a `tabindex`, a grid of its own) has its own keys, Ctrl+C among them, and the grid does not take the focus
back when its rows change. The grid's keys act on its own cells and rows. Nothing has to say
`data-bmesh-interactive` for this.

## Open row

The open row is the row whose details an app panel shows. It carries `aria-current="true"` and the
class `bmesh-row-open`; the focused cell never uses `aria-current`. With `rowClick: "open"`, a click
opens the row unless Shift is held, it is a double-click, the target matches `interactiveSelector`, or
a multi-cell range exists. Enter on a non-editable cell without an inner control also opens it.

`interactionOf(api)` returns the grid's `InteractionHost` (it implements `OpenRowApi`). Its `events` (`InteractionEventsHost`)
carry `OpenRowEvent` (with an `OpenRowSource`: `"click" | "enter" | "menu" | "api"`),
`RowDoubleClickEvent`, `CellActivateEvent` and `EditRejectedEvent`.

```ts
import {
  interactionOf,
  type CellActivateEvent,
  type EditRejectedEvent,
  type InteractionEventsHost,
  type InteractionHost,
  type OpenRowApi,
  type OpenRowEvent,
  type OpenRowSource,
  type RowDoubleClickEvent,
} from "@bmesh/core";

const host: InteractionHost<Row> = interactionOf(api);
const events: InteractionEventsHost = host.events;
events.openRow.subscribe((event: OpenRowEvent) => showPanel(event.rowId));
events.rowDoubleClick.subscribe((event: RowDoubleClickEvent) => openDetails(event.rowId));

const openRow: OpenRowApi<Row> = host;
openRow.setOpenRow("row-42", "menu" satisfies OpenRowSource);
openRow.getOpenRow(); // "row-42"
openRow.getOpenRowData(); // captured at open, refreshed by every fetch carrying the id
```

The panel is app UI: close it when the row disappears, and return focus with
`api.focusCell(openRowId)`. The finance pane keeps opening details on double-click (`rowDoubleClick`).

### A panel that follows the row

Pass `openRow: trackOpenRow()` (an `OpenRowModel`) to `useGridApi` or `createGrid`. With it
`api.events.rowRemoved` (`RowRemovedEvent`) fires, and the row object of the panel is kept up to date when
the row is far outside of the loaded window. Without the option none of this is bundled, and a refresh says
nothing about a row that it did not read.

```tsx
import { useEffect, useSyncExternalStore } from "react";
import { interactionOf, trackOpenRow, type GridApi, type OpenRowModel } from "@bmesh/core";
import { useGridApi, useGridSelector } from "@bmesh/react";

const openRow: OpenRowModel = trackOpenRow();
const api = useGridApi<Row>({ adapter, getRowId, openRow });

const Panel = ({ api }: { api: GridApi<Row> }) => {
  const id = useGridSelector(api, (s) => s.openRowId);
  // Renders when the values of this row change, and not with the grid.
  const row = useSyncExternalStore(
    (listener) => (id === undefined ? () => {} : api.subscribeRow(id, listener)),
    () => interactionOf(api).getOpenRowData(),
  );
  useEffect(
    () =>
      api.events.rowRemoved.subscribe(({ rowIds }) => {
        const host = interactionOf(api);
        if (rowIds.includes(host.getOpenRow() ?? "")) host.setOpenRow(undefined);
      }),
    [api],
  );
  return row ? <Details row={row} /> : null;
};
```

`rowRemoved` names every row that a live patch deletes, once the delete is applied: at once, or with
`applyPending()`. The rows of one flush come in one event. For the open row it also fires in the cases below.

| What happened                                                                                           | The open row was read again | It was not                                                   |
| ------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------ |
| `refresh()`, `invalidate()` of the app or the adapter, or an `applyPending()` that reads the rows again | nothing                     | one request; `rowRemoved` when the server does not return it |
| A query change (filter, search, params, sort, groups, a view that is applied)                           | nothing                     | the same, with the new filter, search and params             |
| A scroll, an expansion, a live patch, stop and start                                                    | nothing                     | nothing                                                      |
| `setAdapter()`                                                                                          | nothing                     | nothing: the panel keeps the last known row                  |

The request has the reason `aux: "resolve-row"`, goes out after the refresh has settled, and is never
sent twice for the same cause. When it fails, the panel stays as it is; one that nobody answers is given up
after 10 seconds when there is a new cause. With an adapter that cannot filter by id, a change of the filter, the
search or the params fires `rowRemoved` when the row is not loaded. A sort, groups and a refresh do not: they
cannot take a row away. The lines of a parent row and pinned rows are not rows of the query, so the grid never asks
for them.

## Grid events

`api.events` tells your app what happened. Each event is an `Observable`: `subscribe(listener)` returns the
function that unsubscribes.

```ts
const off = api.events.sortChange.subscribe((event) => {
  if (event.source === "api") console.log(event.previousSort, event.sort);
});
off();
```

In React, `useGridEvent` does the subscribing: one subscription while the component is mounted, the newest
handler is called, so it may be written inline, and `api` may be left out inside `<BMesh>` or `BMeshProvider`.
A name is a `GridEventName`, and `GridEventOf<Row, "rowClick">` is what its handler gets.
`<BMesh>` takes `onRowClick` and `onSelectionChange` for the two that most pages need.

```tsx
import { BMesh, useGridEvent } from "@bmesh/react";

useGridEvent(api, "sortChange", ({ sort }) => console.log(sort));

const grid = (
  <BMesh
    api={api}
    aria-label="Payments"
    onRowClick={({ rowId }) => console.log(rowId)}
    onSelectionChange={({ selection }) => console.log(selection)}
  />
);
```

| Event                   | Payload                      | What it has                                                                         |
| ----------------------- | ---------------------------- | ----------------------------------------------------------------------------------- |
| `rowClick`              | `RowClickEvent`              | `rowId` and `modifiers` (`KeyModifiers`: `shift`, `ctrl`, `meta`, `alt`).           |
| `rowFocus`              | `RowFocusEvent`              | `rowId`, `source`: `keyboard`, `mouse` or `api`.                                    |
| `scroll`                | `GridScrollEvent`            | `scrollTop`, `scrollLeft`, the `viewportRows`, `source`: `user` or `api`.           |
| `selectionChange`       | `SelectionChangeEvent`       | `selection`, `previousSelection`, `source`: `api`, `state`, `patch`, `view-change`. |
| `sortChange`            | `SortChangeEvent`            | `sort`, `previousSort`, `source`: `api` or `state`.                                 |
| `groupByChange`         | `GroupByChangeEvent`         | `groupBy`, `previousGroupBy`, `source`.                                             |
| `aggregationsChange`    | `AggregationsChangeEvent`    | `aggregations`, `previousAggregations`, `source`.                                   |
| `groupExpansionChange`  | `GroupExpansionChangeEvent`  | `expandedGroups`, `previousExpandedGroups`, `source`.                               |
| `detailExpansionChange` | `DetailExpansionChangeEvent` | `expandedDetail`, `previousExpandedDetail`, `source`.                               |
| `diagnostic`            | `GridDiagnosticEvent`        | A change that was dropped, or an answer that came too late.                         |
| `warning`               | `GridWarningEvent`           | Something the user may need to hear, with a `kind` and a `message`.                 |

The kinds of a warning are `column-filter-dropped`, `adapter-pinned-rows-unsupported`, `action-failed`,
`action-confirm-dismissed` and `state-url-restore-failed`. The context menu events are under
[Actions and context menu](../actions-context-menu/). `column-filter-dropped` tells of each clause that a state, a link or
a new adapter lost, because the grid cannot have it. `facet` says which part of the query it was in: `sort`, `filter`,
`columnFilters`, `groupBy`, `aggregations`, `filterSlots` or `search`. `columnId` is the column or field that it
names, or the name of the slot. The `reason` is `"missing-column"`, `"unsupported"` (the adapter does not declare it),
`"unsupported-operator"`, `"not-groupable"` or `"single-sort"` (the adapter takes one sort, and the first stays). Without a
filter the user sees more rows than the state had: tell them. See
[Only what is declared is asked for](../adapters/#only-what-is-declared-is-asked-for).

A focused cell is a `FocusedCell`, a `CellRef` (`rowId`, `columnId`). A cell range is a `RangeSelection` with
an `anchor` and a `focus` cell. `api.scrollToRow(rowId, options)` takes `ScrollToRowOptions`: `align` is
`"start"`, `"center"`, `"end"` or `"auto"`.

## Row state channel

A row's interaction state (selected, focused column, open, highlights, range spans, editing, band)
reaches the DOM without a React render. The channel for it is a part of the shell, in
[`@bmesh/core/internal`](../internal/) without a promise. `createRowStateChannel(getSnapshot, getExtras?)` builds a
`RowStateChannel` over any snapshot getter. It keeps one entry per _subscribed_ row, so only mounted
rows cost anything, and on each `publish()` it recomputes a primitive key for those rows and
notifies only the rows whose state changed. `getRowState(rowId)` returns a `RowState` that keeps its
identity while the row's key is unchanged.

```ts
import { interactionOf, type RowState } from "@bmesh/core";
import {
  createRowStateChannel,
  type RowStateChannel,
  type RowStateExtras,
} from "@bmesh/core/internal";

// `RowStateExtras` carries inputs that are not on the snapshot yet, today the open row id.
const extras = (): RowStateExtras => ({ openRowId: interactionOf(api).getOpenRow() });
const channel: RowStateChannel = createRowStateChannel(() => api.getSnapshot(), extras);

const off = channel.subscribeRowState("row-42", () => {
  const state: RowState = channel.getRowState("row-42");
  // state.selected, state.open, state.focusedColumnId, state.highlights, state.rangeSpans,
  // state.editing, state.band ("data" | "keep-on-top" | "draft")
  paintRow(state); // write classes and aria-* on the element; no render
});

api.subscribe(() => channel.publish()); // once per published snapshot
channel.size(); // number of subscribed rows (diagnostics and tests)
```

`@bmesh/react` does this for you: its row composer writes `aria-selected`, `aria-current` (the open
row only), `aria-rowindex`, and the selected, open, range and highlight classes onto the row
element from this channel. A selection, focus or open-row change therefore re-renders no row, and a
row that scrolls out of the window leaves nothing behind on another row. Selection is written on the
row only: style the cells of a selected row through it (`.bmesh-row-selected .bmesh-cell`), or better,
paint the row. Of the cells, the focused one and those of a range carry `aria-selected` too. Build your own channel
only when you render rows outside `@bmesh/react`.
