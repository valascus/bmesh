import type { RowAction } from "@bmesh/core";
import type { ActionRunner } from "./action-runner";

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
  /** When supplied, a `requiresConfirm` action awaits this before running. */
  requestConfirm?: RequestConfirm<TRow> | undefined;
  /**
   * Optional in-flight guard shared across clicks/items so a second invocation while a confirm
   * dialog is open does not open a second dialog.
   */
  confirming?: Set<string> | undefined;
}

/**
 * Run a row action through the runner, gating it behind `requestConfirm` when the action declares
 * `requiresConfirm` and a `requestConfirm` callback is provided (ADR-0007). Shared by `ActionsCell`
 * (inline buttons / kebab) and `BMeshContextMenu` (right-click menu) so both confirm consistently.
 */
export const runRowActionWithConfirm = <TRow>({
  runner,
  action,
  row,
  rowId,
  closeMenu,
  requestConfirm,
  confirming,
}: RunRowActionOptions<TRow>): void => {
  const execute = () => {
    void runner.runRow(action, row, closeMenu);
  };
  if (action.requiresConfirm && requestConfirm) {
    if (runner.isPending(action.id) || confirming?.has(action.id)) return;
    confirming?.add(action.id);
    // Not only `closeMenu`, which takes the focus away with the item. This gives it back to the button of the
    // menu first, so the dialog finds it there, and leaves it there.
    document.activeElement?.closest<HTMLElement>("[popover]")?.hidePopover?.();
    closeMenu();
    void requestConfirm({
      actionId: action.id,
      label: action.label,
      rowId,
      ...(action.tone ? { tone: action.tone } : {}),
    })
      .then((confirmed) => {
        if (confirmed) execute();
      })
      .finally(() => {
        confirming?.delete(action.id);
      });
    return;
  }
  execute();
};
