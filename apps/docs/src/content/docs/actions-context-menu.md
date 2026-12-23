---
title: Actions and context menu
summary: Row actions, context menu, and the selection-aware bulk toolbar.
group: features
order: 11
---

Row actions, the context menu, and the selection-driven bulk toolbar are documented in Phase 11.
The full guide lives at `docs/guides/actions-context-menu-bulk-toolbar.md` and is owned by that
phase's docs DoD.

A bulk action gets the saved rows. With [cell editing](../editing/), check `session.getEditing()` before it
starts: a value that is typed, on its way or refused is not in them.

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

A bulk action does not ask `isRowLocked`: a select-all or a ticked group holds rows that the grid never read, so it
cannot say how many of them are locked. Let the server refuse those, and say what it answered.

`BMeshBulkToolbar` shows how many rows are selected and a button for each `BulkAction`. An action that cannot
run says why with a `DisabledState`; a boolean works too, without a reason.

```tsx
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
