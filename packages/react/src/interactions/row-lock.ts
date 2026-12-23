import type { GridApi, RowAction } from "@bmesh/core";
import { gridOptionsOf } from "../hooks/grid-options";

/** What `interaction.isRowLocked` of this grid says now. False without the option. */
export const isRowLocked = <TRow>(api: GridApi<TRow>, row: TRow): boolean =>
  gridOptionsOf(api).get("interaction")?.isRowLocked?.(row) === true;

/**
 * A row action that a locked row does not allow: there it is disabled, and `reason` says why. An action
 * that only reads ("Open", "Copy") goes without it. What the action says of itself holds as before.
 */
export const unlessRowLocked = <TRow>(
  action: RowAction<TRow>,
  reason: string,
): RowAction<TRow> => ({
  ...action,
  disabled: (row, ctx) =>
    isRowLocked(ctx.gridApi, row) || (action.disabled?.(row, ctx) ?? false),
  disabledReason: (row, ctx) =>
    isRowLocked(ctx.gridApi, row) ? reason : action.disabledReason?.(row, ctx),
  onClick(row, ctx) {
    // It may have been locked since it was drawn, or while a confirm dialog was open.
    const { gridApi } = ctx;
    if (isRowLocked(gridApi, gridApi.getRow(gridApi.getRowId(row)) ?? row)) {
      throw new Error(reason); // the runner reports `action-failed`
    }
    return action.onClick(row, ctx);
  },
});
