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

## Bulk actions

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
