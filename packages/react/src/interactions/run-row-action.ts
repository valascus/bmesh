import { resolveRowActionState, type GridApi, type RowAction } from "@bmesh/core";
import { activeElementOf } from "@bmesh/core/internal";
import { formatApiMessage } from "../i18n/format-api-message";
import type { ActionRunner } from "./action-runner";
import { ROW_MENU } from "./focus-controller";
import { internalOf } from "../internal-api";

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
  /**
   * The grid the row is of. With it the row is read again before the act: one that has left, or whose
   * action is not visible or is disabled by now, does not run, and `action-confirm-dismissed` says so.
   * An act on a row does not start again while it asks or runs, from whatever button or menu.
   */
  api?: GridApi<TRow> | undefined;
  /** The button that was pressed. A menu of a row that it is in gives the focus back before the dialog opens. */
  from?: Element | undefined;
}

/** Of an action whose `onClick` refuses a disabled row itself and says why, as `unlessRowLocked` does. */
export const REFUSES_ITSELF: unique symbol = /* @__PURE__ */ Symbol("bmesh.refusesItself");

export interface RefusingAction<TRow> extends RowAction<TRow> {
  [REFUSES_ITSELF]?: (row: TRow, api: GridApi<TRow>) => boolean;
}

/** The acts of each grid that ask or run now: a menu that was opened again knows of them. */
const acting = /* @__PURE__ */ new WeakMap<object, Set<string>>();

const actingOn = (api: object): Set<string> => {
  let acts = acting.get(api);
  if (!acts) acting.set(api, (acts = new Set()));
  return acts;
};

/** The row as it is now, when the action can still run on it; otherwise says why not. */
const rowToActOn = <TRow>(
  api: GridApi<TRow>,
  action: RefusingAction<TRow>,
  rowId: string,
  closeMenu: () => void,
): { row: TRow } | undefined => {
  const actionId = action.id;
  const row = api.getRow(rowId);
  let reason: "target-removed" | "not-allowed" = "target-removed";
  if (row !== undefined) {
    const context = { gridApi: api, refresh: () => api.refresh(), closeMenu };
    const { visible, disabled } = resolveRowActionState(action, row, context);
    if (visible && (!disabled || action[REFUSES_ITSELF]?.(row, api))) return { row };
    reason = "not-allowed";
  }
  internalOf(api)._emitWarning?.({
    kind: "action-confirm-dismissed",
    actionId,
    reason,
    message: formatApiMessage(
      api,
      reason === "not-allowed" ? "bmesh.action.notAllowed" : "bmesh.action.confirmDismissed",
      { actionId },
    ),
  });
  return undefined;
};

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
  api,
  from,
}: RunRowActionOptions<TRow>): Promise<void> => {
  const { id: actionId, label, tone } = action;
  if (action.requiresConfirm && !requestConfirm) return reportNoConfirm(actionId);
  const act = JSON.stringify([rowId, actionId]);
  const acts = api && actingOn(api);
  if (acts?.has(act)) return;
  acts?.add(act);
  try {
    if (action.requiresConfirm) {
      if (runner.isPending(actionId) || confirming?.has(actionId)) return;
      confirming?.add(actionId);
      // Not only `closeMenu`, which takes the focus away with the item. This gives it back to the button of the
      // menu first, so the dialog finds it there, and leaves it there. No other popover: the grid can be in one.
      const menu = from?.closest<HTMLElement>(ROW_MENU);
      menu?.hidePopover?.();
      // In a shadow root Chromium gives it back to nobody: to the cell, or to the button outside of a grid.
      if (menu?.contains(activeElementOf(menu))) {
        (
          menu.closest<HTMLElement>('[tabindex="0"]') ??
          (menu.previousElementSibling as HTMLElement)
        ).focus();
      }
      closeMenu();
      try {
        if (!(await requestConfirm!({ actionId, label, rowId, ...(tone ? { tone } : {}) }))) return;
      } catch {
        return; // a dialog that fails is a no
      } finally {
        confirming?.delete(actionId);
      }
    }
    // What was chosen may be some time ago: a menu or a dialog stays open while rows change.
    const target = api ? rowToActOn(api, action, rowId, closeMenu) : { row };
    if (!target) return closeMenu();
    await runner.runRow(action, target.row, closeMenu);
  } finally {
    acts?.delete(act);
  }
};
