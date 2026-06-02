import type { Selection } from "../selection/selection";
import type { ActionContext, BulkAction, RowAction } from "./column-def";

export interface ResolvedActionState {
  visible: boolean;
  disabled: boolean;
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
): ResolvedActionState => ({
  visible: action.visible ? action.visible(selection, ctx) : true,
  disabled: action.disabled ? action.disabled(selection, ctx) : false,
});
