---
title: Actions and context menu
summary: Row actions, context menu, and the selection-aware bulk toolbar.
group: features
order: 11
---

A row action is a button or a menu item for one row. A bulk action works on the selection. Both are objects
with `id`, `label`, `scope` and `onClick`, and optionally `tone`, `requiresConfirm`, `visible` and `disabled`.
The grid works without `@bmesh/base-ui`; that package has the context menu, the confirm dialog and the bar.
[`<DataGrid>`](../data-grid/) of that package wires them for you; here they are wired by hand.

## Row actions, menu and confirm

```tsx
import { BMeshBulkToolbar, BMeshConfirmDialog, BMeshContextMenu } from "@bmesh/base-ui";
import type { BulkAction, RowAction } from "@bmesh/core";
import {
  BMesh,
  BMeshToolbar,
  renderRowActions,
  useConfirmDialogState,
  useContextMenuState,
  useGridApi,
  type ReactColumnOverlay,
} from "@bmesh/react";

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
const columns: ReactColumnOverlay<Row>[] = [
  { id: "actions", type: "actions", actions: rowActions, renderCell: renderRowActions },
];

const Items = () => {
  const api = useGridApi<Row>({ adapter, getRowId, columns });
  const confirm = useConfirmDialogState(api);
  const context = useContextMenuState(api);
  return (
    <>
      <BMeshToolbar
        api={api}
        bulkActions={bulkActions}
        requestConfirm={confirm.request}
        renderStart={(toolbar) => <BMeshBulkToolbar context={toolbar} />}
      />
      <BMesh api={api} aria-label="Items" requestConfirm={confirm.request} />
      {context.menu ? (
        <BMeshContextMenu
          api={api}
          menu={context.menu}
          close={context.close}
          resolveRowActions={() => rowActions}
          requestConfirm={confirm.request}
        />
      ) : null}
      <BMeshConfirmDialog state={confirm} />
    </>
  );
};
```

- A column of `type: "actions"` shows the `actions` that `visible` leaves. Up to `actionsDisplayMax` (a prop of
  `BMesh`, default 2) they are buttons; with more they are behind one button that opens them.
- The menu of that button stands above everything else, so neither its cell nor the grid cuts it off. It moves with
  its row in a scroll, and is away while the row is scrolled out of the grid. In Firefox it does not see the scroll
  of a box around the grid: there it stays visible until something closes it. Escape or a press elsewhere closes it.
- `onClick` of a row action gets the row and an `ActionContext`: `gridApi`, `refresh()`, which reads the loaded
  rows again, and `closeMenu()`.
- `tone` (`danger`, `success`, `warning`, `info`, `neutral`) puts `bmesh-cell-tone-<tone>` on the button; see
  [Conditional formatting](../conditional-formatting/).
- While the promise of `onClick` runs, its button is busy and does not run it again. A rejected promise gives the
  warning `action-failed`.
- **Confirm.** An action with `requiresConfirm` waits for `requestConfirm`. Pass it to `BMesh` and
  `BMeshContextMenu` for the row actions (and to `ActionsCell` or `runRowActionWithConfirm` when you use them),
  and to `BMeshToolbar` for the bulk actions: **without it the action does not run**, and the console names the
  missing prop. `useConfirmDialogState(api)` gives the request, and drops it with the warning
  `action-confirm-dismissed` when its row is removed meanwhile, or when nothing is selected any more.
- **The row of the act.** `BMeshContextMenu`, the buttons of the grid and `ActionsCell` read the row again
  before a row action runs, after the answer of a dialog too. One that has left, or whose action is not visible
  or is disabled by now, does not run: the warning `action-confirm-dismissed` has the reason `target-removed` or
  `not-allowed`, and a row locked by `unlessRowLocked` shows why. An act on a row that asks or runs does not
  start again from another button or menu. `runRowActionWithConfirm` does this when you give it the `api`.
- **Context menu.** A right-click, the ContextMenu key and Shift+F10 emit `cellContextMenu`, `rowContextMenu`,
  `groupContextMenu` or `headerContextMenu` of `api.events`, with the place (`anchor`). `useContextMenuState`
  keeps the one that is open. A listener of your own sets `event.preventDefault = true` to keep the menu of the
  browser away. `BMeshContextMenu` draws a menu for rows, cells and group rows; a header keeps the
  menu of the browser. Whether a right-click selects the row is
  [an interaction option](../interaction/).

`resolveRowActionState` and `resolveBulkActionState` of `@bmesh/core` say whether an action is visible and
disabled, for controls of your own.

## Your own buttons, menu and dialog

`ActionsCell` of `@bmesh/react` is the cell that shows row actions, as a component. Use it in a `renderCell` of
your own, or outside of a grid. Its props (`ActionsCellProps`) are `api`, `row`, `rowId`, `actions` and
`displayMax`, and optionally `requestConfirm`, `rowName` (the buttons then say "Delete: INV-7") and
`renderKebab`, which draws your own menu from `actions`, `run` and `isPending`.

```tsx
import type { RowAction } from "@bmesh/core";
import { ActionsCell, type ReactColumnOverlay } from "@bmesh/react";

const actions: RowAction<Row>[] = [{ id: "open", label: "Open", scope: "row", onClick: openRow }];

const columns: ReactColumnOverlay<Row>[] = [
  {
    id: "actions",
    renderCell: ({ row, rowId, ctx }) => (
      <ActionsCell
        api={ctx.gridApi}
        row={row}
        rowId={rowId}
        actions={actions}
        displayMax={2}
        rowName={row.reference}
      />
    ),
  },
];
```

For a button or menu that looks like nothing of the above, `createActionRunner({ api, onPendingChange })` runs
actions as the grid does. `runRowActionWithConfirm` also asks first, and with `api` reads the row again.

```ts
import type { RowAction } from "@bmesh/core";
import { createActionRunner, runRowActionWithConfirm, type RequestConfirm } from "@bmesh/react";

const busy = new Set<string>();
const runner = createActionRunner<Row>({
  api,
  onPendingChange: (actionId, pending) =>
    void (pending ? busy.add(actionId) : busy.delete(actionId)),
});

const press = (action: RowAction<Row>, row: Row, requestConfirm: RequestConfirm<Row>) =>
  runRowActionWithConfirm({
    runner,
    action,
    row,
    rowId: row.id,
    closeMenu: () => {},
    requestConfirm,
  });
```

A runner (`ActionRunner`, `ActionRunnerOptions`) has `runRow`, `runBulk` and `isPending`. `runRow` and `runBulk`
resolve `true` when `onClick` finished. They resolve `false` when it failed, which also gives the warning
`action-failed`, or when the same action is still running. `runBulk` also does nothing while a Shift-range is
being read.

A row in markup of your own reports a right-click with `handleRowContextMenu(api, rowId, event)`,
`handleCellContextMenu(api, rowId, columnId, event)` or `handleHeaderContextMenu(api, columnId, event)`. They
emit the event of `api.events`, and keep the menu of the browser away when a listener asks for that. The row
and cell handlers select a row only when [`contextMenuSelection`](../interaction/) says so, as the grid does.

| Type                        | What it is                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `Action`, `ActionBase`      | A row or bulk action; the fields that both have (`id`, `label`, `icon`, `tone`, `requiresConfirm`).                                   |
| `ResolvedActionState`       | `visible`, `disabled` and, if said, `reason`.                                                                                         |
| `ContextMenuState`          | What `useContextMenuState` returns: `menu` and `close()`.                                                                             |
| `OpenContextMenu`           | The open `menu`: `target` (`"cell"`, `"row"`, `"group"`, `"header"`), the ids and the `anchor` (`ContextMenuAnchor`: `x`, `y`, size). |
| `CellContextMenuEvent` etc. | `CellContextMenuEvent`, `RowContextMenuEvent`, `HeaderContextMenuEvent`: the payloads, with `preventDefault` to set.                  |
| `ConfirmDialogState`        | `pending`, `request()`, `resolve(yes)` and `dismiss()`: what a dialog of your own reads and calls.                                    |
| `ConfirmRequest`            | `actionId`, `label`, and optionally `tone` and `rowId`.                                                                               |
| `ConfirmTone`               | The five tones.                                                                                                                       |
| `RequestConfirm`            | The function that `requestConfirm` takes: it resolves `true` to run.                                                                  |
| `RunRowActionOptions`       | The argument of `runRowActionWithConfirm`; `confirming`, a `Set` that you keep, stops a second dialog for the same action.            |
| `BMeshContextMenuProps`     | `api`, `menu`, `close`, `resolveRowActions(rowId)` and `requestConfirm`.                                                              |
| `BMeshConfirmDialogProps`   | `state`, and optionally `title`, `confirmLabel` and `cancelLabel`.                                                                    |

## Locked rows

`interaction.isRowLocked` says which rows nobody can change now. An action says itself whether that concerns it:

```tsx
import type { RowAction } from "@bmesh/core";
import {
  renderRowActions,
  unlessRowLocked,
  useGridApi,
  type ReactColumnOverlay,
} from "@bmesh/react";

const actions: RowAction<Row>[] = [
  { id: "open", label: "Open", scope: "row", onClick: openRow },
  unlessRowLocked(
    { id: "split", label: "Split", scope: "row", onClick: splitRow },
    "A closed item cannot be split",
  ),
];
const columns: ReactColumnOverlay<Row>[] = [
  { id: "actions", type: "actions", actions, renderCell: renderRowActions },
];

const api = useGridApi<Row>({
  adapter,
  getRowId,
  columns,
  interaction: { isRowLocked: (row) => row.status === "closed" },
});
```

- `unlessRowLocked(action, reason)` returns the action, disabled for a locked row. Its own `disabled` and
  `disabledReason` hold as before. It asks again when the action runs. When the row was locked meanwhile,
  behind an open menu or a confirm dialog, the action does not run: the reason stands at the row until the next key
  or press, is announced (or goes to your `announcer`), and the grid emits the warning `action-failed` with the
  `reason` `"row-locked"` and your text as its `message`.
- `disabledReason: (row, ctx) => string | undefined` of a `RowAction` says why it is disabled, for any other cause too.
- `renderRowActions` as `renderCell` of the column draws the same buttons and row menu, and says the reason as the
  tooltip and the description of the button. That one is `aria-disabled`, so it can be focused. Enter on the cell goes
  to its first control, the arrow keys to the next one, Escape back to the cell.
- Without `renderRowActions` the button is only `disabled`, without a reason.
- `BMeshContextMenu` says the reason by itself.

## Bulk actions

`onClick` of a bulk action gets the `Selection`, which describes the rows without listing them; see
[Selection](../selection/). `materialiseSelection` reads the rows when an action needs them. A bulk action works
on the saved rows. With [cell editing](../editing/), check `session.getEditing()` before it starts: a value that is
typed, on its way or refused is not in them.

`BMeshToolbar` gives its slots a context with the `selection` (`count`, `precision`, `isAllMatching`,
`resolving`, `clear()`), `runBulkAction` and `isBulkActionPending`, for a bar of your own. With `onAnnounce` it
says for a screen reader that an action ran; a failed one gives `action-failed` instead.

A bulk action with `requiresConfirm` asks through the `requestConfirm` of `BMeshToolbar`, also when a bar of your own
calls `runBulkAction`. Without it the action does not run. `BMeshConfirmDialog` says how many rows it is about: "12 rows selected", "About 12 rows
selected" when the number is not certain, or no number when it is not known. The number follows the selection while the
dialog is open. A dialog of your own gets `selection()` in the request, which gives `count`, `precision` and
`isAllMatching`; when the selection changed after it was last called, the action does not run and you are asked again. After the yes, `visible` and `disabled` are asked once more. A dialog
that throws or rejects is a no.

A control outside the toolbar uses `runBulkActionWithConfirm({ api, runner, action, requestConfirm })`, with
`runner` from `createActionRunner`. `runner.runBulk` and `runner.runRow` never ask. The types are
`RequestBulkConfirm`, `RunBulkActionOptions`, `ConfirmSelection` (what `selection()` gives) and `PendingConfirm` (what a
dialog reads from `confirm.pending`: `label`, `tone` and, of a bulk action, `rows`).

A bulk action does not ask `isRowLocked`: a select-all or a ticked group holds rows that the grid never read, so it
cannot say how many of them are locked. Let the server refuse those, and say what it answered.

`BMeshBulkToolbar` shows how many rows are selected and a button for each `BulkAction`. An action that cannot
run says why with a `DisabledState`; a boolean works too, without a reason.

```tsx
import type { BulkAction } from "@bmesh/core";

const close: BulkAction<Row> = {
  id: "close",
  label: "Close",
  scope: "bulk",
  disabled: () => ({ disabled: !ready, reason: "Only approved accounts can be closed" }),
  onClick: async (selection, { gridApi }) => {
    await closeOnServer(selection);
    gridApi.clearSelection();
  },
};
```

With a reason the button is `aria-disabled`: it can be focused, and the reason is its description and its
tooltip. While an action runs its button is `aria-disabled` and `aria-busy`, and keeps the focus.

When the bar goes away with the focus in it, after Clear or after an action that clears the selection, the
focus goes to the active cell of the grid. In a bar of your own, call `api.focusCell` with the cell of
`api.getSnapshot().focusedCell`.

## The toolbar slots

`BMeshToolbar` of `@bmesh/react` has no look of its own. Its props (`BMeshToolbarProps`) are `api`,
`bulkActions`, `onAnnounce`, and the slots `renderStart` and `renderEnd`. Each slot gets a `GridToolbarContext`:

| Field                                            | What it has                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `selection`                                      | `GridToolbarSelectionContext`: also the `selection` value itself. |
| `bulkActions`                                    | The actions that you passed.                                      |
| `runBulkAction`, `resolveBulkAction`             | Run one; say whether it is visible and disabled.                  |
| `isBulkActionPending`                            | Whether one is running.                                           |
| `columnLayout`, `columnFilters`, `formatContext` | What chips and column pickers need.                               |
| `clearAllColumnFilters`                          | Removes the column filters.                                       |
| `messages`                                       | A `MessageReader`: `messages(key, fallback)`.                     |
| `portalContainer`                                | Where your menus and popovers should render.                      |

`columnLayout` is a `ColumnLayoutState`, as in `api.getSnapshot()`: the columns in `visibleStart`,
`visibleMain`, `visibleEnd` and `hidden`, their `widths` and the `totalWidth`.

`@bmesh/base-ui` has parts that fit. `BMeshBulkToolbar` takes the context (`BMeshBulkToolbarProps`).
`DefaultFilterChipBar` shows a chip with a remove button for each column filter, and "Clear all filters"
(`DefaultFilterChipBarProps`: `context`). `DefaultBMeshToolbar` is `BMeshToolbar` with those chips; it takes
`api` and `renderEnd` (`DefaultBMeshToolbarProps`).

```tsx
import { BMeshExportMenu, DefaultBMeshToolbar } from "@bmesh/base-ui";

const toolbar = <DefaultBMeshToolbar api={api} renderEnd={() => <BMeshExportMenu api={api} />} />;
```
