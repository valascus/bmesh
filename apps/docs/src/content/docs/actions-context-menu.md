---
title: Actions and context menu
summary: Row actions, context menu, and the selection-aware bulk toolbar.
group: features
order: 11
---

A row action is a button or a menu item for one row. A bulk action works on the selection. Both are objects
with `id`, `label`, `scope` and `onClick`, and optionally `tone`, `requiresConfirm`, `visible` and `disabled`.
The grid works without `@bmesh/base-ui`; that package has the context menu, the confirm dialog and the bar.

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
  `BMeshContextMenu` for the row actions, and to `BMeshToolbar` for the bulk actions: **without it the action runs
  at once**. `useConfirmDialogState(api)` gives the request, and drops it with the warning
  `action-confirm-dismissed` when its row is removed meanwhile, or when nothing is selected any more.
- **Context menu.** A right-click, the ContextMenu key and Shift+F10 emit `cellContextMenu`, `rowContextMenu`,
  `groupContextMenu` or `headerContextMenu` of `api.events`, with the place (`anchor`). `useContextMenuState`
  keeps the one that is open. A listener of your own sets `event.preventDefault = true` to keep the menu of the
  browser away. `BMeshContextMenu` draws a menu for rows, cells and group rows; a header keeps the
  menu of the browser. Whether a right-click selects the row is
  [an interaction option](../interaction/).

`resolveRowActionState` and `resolveBulkActionState` of `@bmesh/core` say whether an action is visible and
disabled, for controls of your own.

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
[Selection](../selection-v2/). `materialiseSelection` reads the rows when an action needs them. A bulk action works
on the saved rows. With [cell editing](../editing/), check `session.getEditing()` before it starts: a value that is
typed, on its way or refused is not in them.

`BMeshToolbar` gives its slots a context with the `selection` (`count`, `precision`, `isAllMatching`,
`resolving`, `clear()`), `runBulkAction` and `isBulkActionPending`, for a bar of your own. With `onAnnounce` it
says for a screen reader that an action ran; a failed one gives `action-failed` instead.

A bulk action with `requiresConfirm` asks through the `requestConfirm` of `BMeshToolbar`, also when a bar of your own
calls `runBulkAction`. `BMeshConfirmDialog` says how many rows it is about: "12 rows selected", "About 12 rows
selected" when the number is not certain, or no number when it is not known. The number follows the selection while the
dialog is open. A dialog of your own gets `selection()` in the request, which gives `count`, `precision` and
`isAllMatching`; when the selection changed after it was last called, the action does not run and you are asked again.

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
