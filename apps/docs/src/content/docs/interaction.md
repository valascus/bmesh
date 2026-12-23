---
title: Keyboard, focus and interaction policy
summary: Interaction options (row click, context menu, Escape), the keyboard map, roving focus and the open row.
group: features
order: 5
---

## Interaction options

`InteractionOptions` is a per-grid option (`useGridApi({ interaction })`, compared structurally, so an
inline object recreated on every render costs nothing). Every field is optional; the library defaults
(D-22) are in `DEFAULT_INTERACTION_OPTIONS`, and `resolveInteractionOptions(options)` applies them and
returns a `ResolvedInteractionOptions`.

```ts
import {
  DEFAULT_INTERACTION_OPTIONS,
  DEFAULT_INTERACTIVE_SELECTOR,
  resolveInteractionOptions,
  type ContextMenuSelectionPolicy,
  type EscapePolicy,
  type InteractionOptions,
  type ResolvedInteractionOptions,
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
const resolved: ResolvedInteractionOptions<Row> = resolveInteractionOptions(interaction);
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
[Checkbox column](../selection-v2/#checkbox-column).

## Keyboard map

The Grid element is **one tab stop**. Exactly one element inside it has `tabIndex=0`: the active
cell, initially the first header cell. Every other cell and every nested control (row-action
buttons, checkboxes, links) is `tabIndex=-1`. The header row is part of the navigation. One set of
listeners on the Grid element handles header and body keys.

| Key                               | Header cell                                                   | Data cell                                                                      | Group row                     |
| --------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------- |
| Tab / Shift+Tab                   | leave the grid                                                | leave the grid                                                                 | leave the grid                |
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

Banner, empty, no-results and error rows are one-cell rows in the order: arrow down from the header
to reach them and press Enter to run their action (Try again, Clear filters). With more than one
control, Enter enters **widget mode**, and Escape leaves it. An open editor takes every key first.
`dir="rtl"` swaps Left and Right.

## Open row

The open row is the row whose details an app panel shows. It carries `aria-current="true"` and the
class `bmesh-row-open`; the focused cell never uses `aria-current`. With `rowClick: "open"`, a click
opens the row unless Shift is held, it is a double-click, the target matches `interactiveSelector`, or
a multi-cell range exists. Enter on a non-editable cell without an inner control also opens it.

`interactionOf(api)` returns the grid's `InteractionHost` (it implements `OpenRowApi`; a plain
`createInteractionHost(api)` makes a detached one for tests). Its `events` (`InteractionEventsHost`)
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

## Row state channel

A row's interaction state (selected, focused column, open, highlights, range spans, editing, band)
reaches the DOM without a React render. `createRowStateChannel(getSnapshot, getExtras?)` builds a
`RowStateChannel` over any snapshot getter. It keeps one entry per _subscribed_ row, so only mounted
rows cost anything, and on each `publish()` it recomputes a primitive key for those rows and
notifies only the rows whose state changed. `getRowState(rowId)` returns a `RowState` that keeps its
identity while the row's key is unchanged.

```ts
import {
  createRowStateChannel,
  interactionOf,
  type RowState,
  type RowStateChannel,
  type RowStateExtras,
} from "@bmesh/core";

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
