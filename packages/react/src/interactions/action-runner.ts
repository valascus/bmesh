import type {
  ActionContext,
  BulkAction,
  GridApi,
  GridWarningEvent,
  RowAction,
  Selection,
} from "@bmesh/core";
import { formatApiMessage } from "../i18n/format-api-message";

interface WarningEmitter {
  _emitWarning?: (event: GridWarningEvent) => void;
}

export interface ActionRunner<TRow> {
  /** Resolves `true` when the action's onClick completed, `false` when it threw or was skipped. */
  runRow(action: RowAction<TRow>, row: TRow, closeMenu: () => void): Promise<boolean>;
  /**
   * Resolves `true` when the action's onClick completed, `false` when it threw or was skipped. Does not
   * ask: `runBulkActionWithConfirm` does.
   */
  runBulk(
    action: BulkAction<TRow>,
    selection: Selection<TRow>,
    closeMenu: () => void,
  ): Promise<boolean>;
  isPending(actionId: string): boolean;
}

export interface ActionRunnerOptions<TRow> {
  api: GridApi<TRow>;
  onPendingChange: (actionId: string, pending: boolean) => void;
}

export const createActionRunner = <TRow>(
  options: ActionRunnerOptions<TRow>,
): ActionRunner<TRow> => {
  const pending = new Set<string>();
  const { api, onPendingChange } = options;
  /** `target`: the row, or the selection. */
  const run = async <TTarget>(
    action: {
      id: string;
      scope: "row" | "bulk";
      onClick: (target: TTarget, ctx: ActionContext<TRow>) => void | Promise<void>;
    },
    target: TTarget,
    closeMenu: () => void,
  ): Promise<boolean> => {
    if (pending.has(action.id)) return false;
    pending.add(action.id);
    onPendingChange(action.id, true);
    try {
      await action.onClick(target, {
        gridApi: api,
        refresh: () => api.refresh({ mode: "reset" }),
        closeMenu,
      });
      return true;
    } catch {
      (api as unknown as WarningEmitter)._emitWarning?.({
        kind: "action-failed",
        actionId: action.id,
        scope: action.scope,
        reason: "rejected",
        message: formatApiMessage(api, "bmesh.action.failed", { actionId: action.id }),
      });
      return false;
    } finally {
      pending.delete(action.id);
      onPendingChange(action.id, false);
    }
  };

  return {
    runRow: run,
    // While a Shift-range is being read, these are the rows from before it.
    runBulk: async (action, selection, closeMenu) =>
      !api.getSnapshot().rangeResolving && run(action, selection, closeMenu),
    isPending: (actionId) => pending.has(actionId),
  };
};
