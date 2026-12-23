import type { BulkAction, GridApi, Selection } from "@bmesh/core";
import type { ConfirmRequest, ConfirmSelection } from "../hooks/use-confirm-dialog-state";
import { isWholeMatch, shownCount } from "../selection/shown-count";
import type { ActionRunner } from "./action-runner";

/** Asks before a bulk action runs. `useConfirmDialogState(api).request` is one. */
export type RequestBulkConfirm = (request: ConfirmRequest) => Promise<boolean>;

export interface RunBulkActionOptions<TRow> {
  api: GridApi<TRow>;
  runner: ActionRunner<TRow>;
  action: BulkAction<TRow>;
  closeMenu?: (() => void) | undefined;
  /** When supplied, a `requiresConfirm` action awaits this before running. */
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
 * selection changed after the question was last told of it, it asks again. Resolves `true` when the
 * action completed.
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
  if (action.requiresConfirm && requestConfirm) {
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
        if (!(await requestConfirm(request)) || isEmpty(current())) return false;
      } while (named !== current());
    } finally {
      confirming?.delete(id);
    }
  }
  return runner.runBulk(action, current(), closeMenu);
};
