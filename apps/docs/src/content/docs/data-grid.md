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

The chips, the bulk bar and the banner take no room while they have nothing to show. A control that the adapter
cannot honour is not offered. Every word comes from the [messages](../i18n/).

`rowActions` are those of the actions column when you leave them out, so you write them once. Give them for
a menu that offers something else. Where a row has no action to show, the browser shows its own menu.

## Props

`DataGrid` takes `api`, `rowActions`, `bulkActions` and every other prop of `<BMesh api>`, such as `footer`,
`overlay`, `renderEmpty` or `renderDetail`.

## Parts

Each part is there when you leave its prop out. `false` takes it away: it is not mounted and listens to
nothing. An element or a render function takes its place.

| Prop              | The function gets                                          |
| ----------------- | ---------------------------------------------------------- |
| `toolbar`         | `GridToolbarContext`, and draws the content of the toolbar |
| `headerMenu`      | `ColumnHeaderSlotContext`, once for each column header     |
| `filterPopover`   | `ColumnFilterSlotContext`, once for each filterable column |
| `selectAllBanner` | `SelectionBannerContext`                                   |
| `contextMenu`     | `BMeshContextMenuProps`, while a menu is open              |
| `confirmDialog`   | `ConfirmDialogState`                                       |
| `liveRegion`      | the latest message, for a live region of your own          |

The type of a part is `DataGridPart`, and that of the props `DataGridProps`.

- An element in the place of `toolbar`, `selectAllBanner` or `contextMenu` does its own wiring, for example with
  `useSelectionBanner(api)` or `useContextMenuState(api)`. An element toolbar also runs its own bulk actions.
- The parts stay exported. A `toolbar` function that adds a button of its own keeps the chips and the bar:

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
        <BMeshBulkToolbar context={context} />
      </>
    )}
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
