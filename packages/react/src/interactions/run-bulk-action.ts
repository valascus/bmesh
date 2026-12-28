import { resolveBulkActionState, type BulkAction, type GridApi, type Selection } from "@bmesh/core";
import type { ConfirmRequest, ConfirmSelection } from "../hooks/use-confirm-dialog-state";
import { isWholeMatch, shownCount } from "../selection/shown-count";
import type { ActionRunner } from "./action-runner";
import { reportNoConfirm } from "./run-row-action";

/** Asks before a bulk action runs. `useConfirmDialogState(api).request` is one. */
export type RequestBulkConfirm = (request: ConfirmRequest) => Promise<boolean>;

export interface RunBulkActionOptions<TRow> {
  api: GridApi<TRow>;
  runner: ActionRunner<TRow>;
  action: BulkAction<TRow>;
  closeMenu?: (() => void) | undefined;
  /** A `requiresConfirm` action awaits this before running, and does not run without it. */
  requestConfirm?: RequestBulkConfirm | undefined;
  /** Shared by the presses of one bar: while an action asks, a second press does not ask again. */
  confirming?: Set<string> | undefined;
}

const nothing = (): void => {};

const isEmpty = <TRow>({ base, rules, include }: Selection<TRow>): boolean =>
  base === "none" && rules.size + include.size === 0;

/**
 * Run a bulk action on the selection of the grid. One with `requiresConfirm` asks `requestConfirm`
 * first, like `runRowActionWithConfirm`. It never runs on other rows than those it named: when the
 * selection changed after the question was last told of it, it asks again. After the yes the action says
 * once more whether it can run on them (`visible`, `disabled`). A dialog that fails is a no. Resolves `true`
 * when the action completed.
 */
export const runBulkActionWithConfirm = async <TRow>({
  api,
  runner,
  action,
  closeMenu = nothing,
  requestConfirm,
  confirming,
}: RunBulkActionOptions<TRow>): Promise<boolean> => {
  const current = (): Selection<TRow> => api.getSnapshot().selection;
  const { id, label, tone } = action;
  const canRun = (): boolean => {
    const ctx = { gridApi: api, refresh: () => api.refresh(), closeMenu };
    const { visible, disabled } = resolveBulkActionState(action, current(), ctx);
    return visible && !disabled && !isEmpty(current());
  };
  if (action.requiresConfirm) {
    if (!requestConfirm) {
      reportNoConfirm(id);
      return false;
    }
    // The rows from before a Shift-range that is being read are not what it would run on.
    if (api.getSnapshot().rangeResolving || runner.isPending(id) || confirming?.has(id)) {
      return false;
    }
    confirming?.add(id);
    try {
      let named: Selection<TRow>;
      const selection = (): ConfirmSelection => {
        named = current();
        return { ...shownCount(api), isAllMatching: isWholeMatch(named) };
      };
      do {
        named = current();
        const request = { actionId: id, label, selection, ...(tone ? { tone } : {}) };
        if (!(await requestConfirm(request)) || !canRun()) return false;
      } while (named !== current());
    } catch {
      return false; // a dialog that fails is a no
    } finally {
      confirming?.delete(id);
    }
  }
  return runner.runBulk(action, current(), closeMenu);
};
