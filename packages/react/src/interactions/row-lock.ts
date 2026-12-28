import type { GridApi, RowAction } from "@bmesh/core";
import { gridOptionsOf } from "../hooks/grid-options";
import { REFUSES_ITSELF, type RefusingAction } from "./run-row-action";
import { sayRefusal } from "./say-refusal";

const reported = /* @__PURE__ */ new WeakSet<object>();

/**
 * What `interaction.isRowLocked` of this grid says now. False without the option. A function that throws
 * did not say that the row is free: then it is locked, and the error is on the console, once for a grid.
 */
export const isRowLocked = <TRow>(api: GridApi<TRow>, row: TRow): boolean => {
  try {
    return gridOptionsOf(api).get("interaction")?.isRowLocked?.(row) === true;
  } catch (error) {
    if (!reported.has(api)) console.error("[bmesh] interaction.isRowLocked:", error);
    reported.add(api);
    return true;
  }
};

/**
 * A row action that a locked row does not allow: there it is disabled, and `reason` says why. An action
 * that only reads ("Open", "Copy") goes without it. What the action says of itself holds as before.
 */
export const unlessRowLocked = <TRow>(action: RowAction<TRow>, reason: string): RowAction<TRow> => {
  const locked: RefusingAction<TRow> = {
    ...action,
    // Locked behind an open menu or a confirm dialog: the grid still calls `onClick`, which says why.
    [REFUSES_ITSELF]: (row, api) => isRowLocked(api, row),
    disabled: (row, ctx) => isRowLocked(ctx.gridApi, row) || (action.disabled?.(row, ctx) ?? false),
    disabledReason: (row, ctx) =>
      isRowLocked(ctx.gridApi, row) ? reason : action.disabledReason?.(row, ctx),
    onClick(row, ctx) {
      // It may have been locked since it was drawn, behind an open menu or a confirm dialog.
      const { gridApi } = ctx;
      const rowId = gridApi.getRowId(row);
      if (isRowLocked(gridApi, gridApi.getRow(rowId) ?? row)) {
        return sayRefusal(gridApi, action.id, rowId, reason);
      }
      return action.onClick(row, ctx);
    },
  };
  return locked;
};
