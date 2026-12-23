---
title: Edit seams
summary: The render seams editing plugs into, the single canEdit gate and per-cell edit state.
group: features
order: 21
---

The grid owns no editor. [`@bmesh/editing`](../editing/) has one; this page is for writing your own. An
editing package attaches one `EditController` per grid, and the grid
exposes the seams it needs: the one gate that decides whether a cell can be edited, a per-cell edit
state with a single writer, and the rows an open editor keeps mounted.

```ts
import {
  attachedEditSeamsOf,
  createEditSeams,
  editSeamsOf,
  type CellEditState,
  type EditController,
  type EditorBinding,
  type EditPhase,
  type EditRejectReason,
  type EditSeams,
  type EditSeamsRuntime,
  type EditTrigger,
} from "@bmesh/core";

const seams: EditSeamsRuntime<Row> = editSeamsOf(api); // `createEditSeams(api)` makes a detached one
const controller: EditController<Row> = {
  canEdit: (rowId, columnId) => columnId !== "id",
  activate: (rowId, columnId, trigger: EditTrigger) => openEditor(rowId, columnId, trigger),
  bind: (rowId, columnId): EditorBinding<Row> => bindEditor(rowId, columnId),
};
const attached = seams.attachEditController(controller); // a second attach returns err
```

`editSeamsOf(api)` makes the seams of a grid on the first call. The grid itself only reads them, with
`attachedEditSeamsOf(api)` (`undefined` until something called `editSeamsOf`), so an app without an
editor does not bundle their code. A controller can be attached at any time, also while the grid is on
screen.

## The one gate

`canEdit(rowId, columnId)` is true only when the column is `editable` (a boolean or a row
predicate), the row is not locked (`setRowLockedPredicate`; `useCellEditing` passes
`InteractionOptions.isRowLocked` on to it), it is a data row, a controller
is attached and the controller agrees. `startEdit(rowId, columnId)` uses the same gate; on failure it
emits `editRejected` with an `EditRejectReason` (`"no-controller"`, `"column-not-editable"`,
`"row-locked"`, `"not-a-data-row"` or `"controller-declined"`) and returns an error. Enter, F2 and a
double-click go through the same path with their `EditTrigger`; a successful activation emits
`cellActivate`.

## Cell edit state

`setCellEditState(rowId, columnId, state)` writes a `CellEditState` (an `EditPhase` of `"editing"`,
`"saving"` or `"error"`, plus the draft value and error text) and notifies only that cell's
`subscribeCellEdit` listeners. Only an attached controller writes; `undefined` clears the state. While
a cell has state, `getRetainedRowIds()` includes its row, so the row stays mounted when it scrolls
away. `EditSeams` is the contract; `EditSeamsRuntime` adds the shell's helpers (`activate`,
`rejectReason`, `setRowLockedPredicate`).
