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
  const emitWarning = (event: GridWarningEvent): void => {
    (options.api as unknown as WarningEmitter)._emitWarning?.(event);
  };

  const buildContext = (closeMenu: () => void): ActionContext<TRow> => ({
    gridApi: options.api,
    refresh: () => options.api.refetch(),
    closeMenu,
  });

  const run = async (
    action: { id: string; scope: "row" | "bulk" },
    invoke: (ctx: ActionContext<TRow>) => void | Promise<void>,
    closeMenu: () => void,
  ): Promise<boolean> => {
    if (pending.has(action.id)) return false;
    pending.add(action.id);
    options.onPendingChange(action.id, true);
    try {
      await invoke(buildContext(closeMenu));
      return true;
    } catch {
      emitWarning({
        kind: "action-failed",
        actionId: action.id,
        scope: action.scope,
        reason: "rejected",
        message: formatApiMessage(options.api, "bmesh.action.failed", { actionId: action.id }),
      });
      return false;
    } finally {
      pending.delete(action.id);
      options.onPendingChange(action.id, false);
    }
  };

  return {
    runRow(action, row, closeMenu) {
      return run(action, (ctx) => action.onClick(row, ctx), closeMenu);
    },
    async runBulk(action, selection, closeMenu) {
      // A Shift-range is being read: these are the rows from before it.
      if (options.api.getSnapshot().rangeResolving) return false;
      return run(action, (ctx) => action.onClick(selection, ctx), closeMenu);
    },
    isPending(actionId) {
      return pending.has(actionId);
    },
  };
};
