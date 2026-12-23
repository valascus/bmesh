import type { Selection } from "../selection/sel";
import type { ActionContext, BulkAction, RowAction } from "./column-def";

export interface ResolvedActionState {
  visible: boolean;
  disabled: boolean;
  /** Why a bulk action is disabled, when it says so. */
  reason?: string | undefined;
}

export const resolveRowActionState = <TRow>(
  action: RowAction<TRow>,
  row: TRow,
  ctx: ActionContext<TRow>,
): ResolvedActionState => ({
  visible: action.visible ? action.visible(row, ctx) : true,
  disabled: action.disabled ? action.disabled(row, ctx) : false,
});

export const resolveBulkActionState = <TRow>(
  action: BulkAction<TRow>,
  selection: Selection<TRow>,
  ctx: ActionContext<TRow>,
): ResolvedActionState => {
  const state = action.disabled?.(selection, ctx) ?? false;
  return {
    visible: action.visible ? action.visible(selection, ctx) : true,
    ...(typeof state === "boolean" ? { disabled: state } : state),
  };
};
