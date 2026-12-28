---
title: DataGrid
summary: One component with the toolbar, menus, filters, confirm dialog and select-all banner wired together.
group: features
order: 2
---

`<DataGrid>` of `@bmesh/base-ui` is `<BMesh api>` with the other parts of that package around it. You give it the
grid from `useGridApi` and your actions:

```tsx
import { DataGrid } from "@bmesh/base-ui";
import type { BulkAction, RowAction } from "@bmesh/core";
import {
  renderRowActions,
  selectionColumn,
  useGridApi,
  type ReactColumnOverlay,
} from "@bmesh/react";
import "@bmesh/react/styles.css";

const rowActions: RowAction<Row>[] = [
  { id: "open", label: "Open", scope: "row", onClick: openRow },
  {
    id: "delete",
    label: "Delete",
    scope: "row",
    tone: "danger",
    requiresConfirm: true,
    onClick: deleteRow,
  },
];
const bulkActions: BulkAction<Row>[] = [
  { id: "send", label: "Send", scope: "bulk", onClick: sendSelected },
];
const extraColumns: ReactColumnOverlay<Row>[] = [
  { id: "actions", type: "actions", actions: rowActions, renderCell: renderRowActions },
];

const Items = () => {
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns: [selectionColumn(), ...extraColumns],
  });
  return <DataGrid api={api} aria-label="Items" bulkActions={bulkActions} />;
};
```

That has:

- the toolbar with a chip for each column filter and, while rows are selected, the bulk bar;
- the menu in each column header, and the filter button where the adapter can filter the column;
- the banner that offers to select all matching rows, where the adapter can;
- the menu of a right click or Shift+F10, with `rowActions`;
- one confirm dialog for every action with `requiresConfirm`, from a row button, the menu or the bulk bar;
- the announcement of a bulk action that was done.

A control that the adapter cannot honour is not offered. Every word comes from the [messages](../i18n/).

`rowActions` are those of the actions column when you leave them out, so you write them once. Give them for
a menu that offers something else. Where a row has no action to show, the browser shows its own menu.

Before an action of a row runs, the row is read again: one that has left, or whose action is not visible or is
disabled by now, does not run, and the grid gives the warning `action-confirm-dismissed`. An action that asks or
runs does not start again on that row. When `api` becomes another grid, an open menu and an open dialog close,
and the answer is no.

## The line of a selection

The bulk bar and the banner share one line above the grid. It keeps its height while it is empty, so a tick
moves no row under the pointer. A grid has that line when it has `bulkActions` or the checkbox column; without
both it shows neither bar nor banner (`bulkActions={[]}` asks for them). A grid that selects nothing
(`createGrid` without `selection`) has no such line. Filter chips are above it and take no
room while there is none. The variable `--bmesh-selection-room` (default `2.5rem`) sets the height.

## Props

`DataGrid` takes `api`, `rowActions`, `bulkActions`, `requestConfirm` and every other prop of `<BMesh api>`,
such as `footer`, `overlay`, `renderEmpty` or `renderDetail`, but for `renderColumnHeaderControls` and
`renderColumnFilterControl`: here they are `headerMenu` and `filterPopover`.

## Parts

Each part is there when you leave its prop out. `false` takes it away: it is not mounted and listens to
nothing. A function draws another in its place; one that needs nothing of its context ignores it.

| Prop              | In the place of                        | The function gets                  |
| ----------------- | -------------------------------------- | ---------------------------------- |
| `toolbar`         | the chips and the bulk bar             | `GridToolbarContext`               |
| `headerMenu`      | the menu button of each column header  | `ColumnHeaderSlotContext`          |
| `filterPopover`   | the filter button and popover          | `ColumnFilterSlotContext`          |
| `selectAllBanner` | the banner                             | `SelectionBannerContext`           |
| `contextMenu`     | the menu of a row                      | `BMeshContextMenuProps`, when open |
| `confirmDialog`   | the confirm dialog                     | `ConfirmDialogState`               |
| `liveRegion`      | the announcement of a done bulk action | the latest message                 |

The type of a part is `DataGridPart`, and that of the props `DataGridProps`.

- `toolbar={false}` takes the chips and the bulk bar away; the banner stays.
- A `confirmDialog` function shows `state.pending` and calls `state.resolve`, or the action never runs.
- The parts stay exported. A `toolbar` function that adds a button of its own keeps the chips and the bar. Its
  bar is its own, so it keeps its room with `bmesh-selection-room`:

```tsx
import { BMeshBulkToolbar, BMeshExportMenu, DataGrid, DefaultFilterChipBar } from "@bmesh/base-ui";

const Items = () => (
  <DataGrid
    api={api}
    aria-label="Items"
    toolbar={(context) => (
      <>
        <DefaultFilterChipBar context={context} />
        <BMeshExportMenu api={context.api} fileName="items" />
        <div className="bmesh-selection-room">
          <BMeshBulkToolbar context={context} />
        </div>
      </>
    )}
    selectAllBanner={false}
  />
);
```

## A confirm of your own

`requestConfirm` asks in the place of the dialog, for all three kinds of action. A row action has a `rowId`; a
bulk action has `selection()`, which says how many rows. It resolves `true` to run the action.

```tsx
import { DataGrid } from "@bmesh/base-ui";

const Items = () => (
  <DataGrid
    api={api}
    aria-label="Items"
    requestConfirm={async ({ label, selection }) => {
      const rows = selection?.().count;
      return window.confirm(rows === undefined ? `${label}?` : `${label}: ${rows} rows?`);
    }}
  />
);
```

With `confirmDialog={false}` and no `requestConfirm`, an action that must ask does not run, and the console says
so.

## By hand

For another layout, wire the parts yourself: see [Actions and context menu](../actions-context-menu/) and
[Composition parts](../composition/). `useContextMenuState(api, { offers })` is how `DataGrid` leaves the menu
of the browser where there is nothing to offer (`ContextMenuStateOptions`).

The parts alone take no room until they have something to show, so the first tick moves the rows. To keep
their place, put the bar and the banner into one element with the class `bmesh-selection-room` above the grid,
the bar first; `@bmesh/react/styles.css` gives it one height.
