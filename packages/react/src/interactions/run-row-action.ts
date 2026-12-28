import type { RowAction } from "@bmesh/core";
import type { ActionRunner } from "./action-runner";
import { ROW_MENU } from "./focus-controller";

/** Tone presented to a confirm dialog; mirrors `ActionBase.tone` but as a closed union. */
export type ConfirmTone = "danger" | "success" | "warning" | "info" | "neutral";

/**
 * Slot signature shared by `BMeshSlots.requestConfirm` and `ActionsCell`/`BMeshContextMenu`.
 * `TRow` is retained for call-site symmetry even though the request shape does not depend on it.
 */
export type RequestConfirm<_TRow> = (request: {
  actionId: string;
  label: string;
  rowId: string;
  tone?: ConfirmTone;
}) => Promise<boolean>;

export interface RunRowActionOptions<TRow> {
  runner: ActionRunner<TRow>;
  action: RowAction<TRow>;
  row: TRow;
  rowId: string;
  closeMenu: () => void;
  /** A `requiresConfirm` action awaits this before running, and does not run without it. */
  requestConfirm?: RequestConfirm<TRow> | undefined;
  /**
   * Optional in-flight guard shared across clicks/items so a second invocation while a confirm
   * dialog is open does not open a second dialog.
   */
  confirming?: Set<string> | undefined;
}

/** An action that needs a confirm and has nothing to ask does not run: a forgotten prop must not delete. */
export const reportNoConfirm = (actionId: string): void => {
  console.error(
    `[bmesh] "${actionId}" did not run: it has requiresConfirm and there is no requestConfirm. ` +
      "Pass it to <BMesh>, <BMeshContextMenu> or <ActionsCell> for row actions, to <BMeshToolbar> for bulk actions.",
  );
};

/**
 * Run a row action through the runner. One with `requiresConfirm` asks `requestConfirm` first, and
 * does not run without it (ADR-0007). Shared by `ActionsCell` (inline buttons / kebab) and
 * `BMeshContextMenu` (right-click menu) so both confirm consistently.
 */
export const runRowActionWithConfirm = async <TRow>({
  runner,
  action,
  row,
  rowId,
  closeMenu,
  requestConfirm,
  confirming,
}: RunRowActionOptions<TRow>): Promise<void> => {
  const { id: actionId, label, tone } = action;
  if (action.requiresConfirm) {
    if (!requestConfirm) return reportNoConfirm(actionId);
    if (runner.isPending(actionId) || confirming?.has(actionId)) return;
    confirming?.add(actionId);
    // Not only `closeMenu`, which takes the focus away with the item. This gives it back to the button of the
    // menu first, so the dialog finds it there, and leaves it there. No other popover: the grid can be in one.
    document.activeElement?.closest<HTMLElement>(ROW_MENU)?.hidePopover?.();
    closeMenu();
    try {
      if (!(await requestConfirm({ actionId, label, rowId, ...(tone ? { tone } : {}) }))) return;
    } catch {
      return; // a dialog that fails is a no
    } finally {
      confirming?.delete(actionId);
    }
  }
  void runner.runRow(action, row, closeMenu);
};
