import { useCallback, useEffect, useRef, useState } from "react";
import type { GridApi, GridWarningEvent } from "@bmesh/core";
import { formatApiMessage } from "../i18n/format-api-message";
import type { ConfirmTone } from "../interactions/run-row-action";
import type { ShownCount } from "../selection/shown-count";

interface WarningEmitter {
  _emitWarning?: (event: GridWarningEvent) => void;
}

/** The rows that a bulk action would run on, as certain as that is known. */
export interface ConfirmSelection extends ShownCount {
  /** Every matching row, none unticked. */
  readonly isAllMatching: boolean;
}

export interface ConfirmRequest {
  actionId: string;
  label: string;
  tone?: ConfirmTone;
  /**
   * When supplied alongside an `api`, the dialog watches this row and auto-dismisses (resolving
   * `false`) if the row is removed while the dialog is open — emitting an `action-confirm-dismissed`
   * warning so the action does not run against a target that no longer exists (ADR-0007).
   */
  rowId?: string;
  /**
   * Of a bulk action: the rows it would run on now. Alongside an `api` the dialog reads it again while it
   * is open, and closes (resolving `false`) when nothing is selected any more.
   */
  selection?: () => ConfirmSelection;
}

export interface PendingConfirm extends Omit<ConfirmRequest, "selection"> {
  /** Of a bulk action: the rows to name. */
  readonly rows?: ConfirmSelection;
}

export interface ConfirmDialogState {
  pending: PendingConfirm | undefined;
  request: (req: ConfirmRequest) => Promise<boolean>;
  resolve: (confirmed: boolean) => void;
  /** Force-close (e.g. the target row was deleted) — resolves the open request as `false`. */
  dismiss: () => void;
  /** The grid whose words and language the dialog speaks. */
  api?: GridApi<unknown> | undefined;
}

const isSameRows = (a: ConfirmSelection | undefined, b: ConfirmSelection): boolean =>
  a !== undefined &&
  a.count === b.count &&
  a.precision === b.precision &&
  a.isAllMatching === b.isAllMatching;

export const useConfirmDialogState = <TRow = unknown>(api?: GridApi<TRow>): ConfirmDialogState => {
  const [pending, setPending] = useState<PendingConfirm | undefined>(undefined);
  const resolverRef = useRef<((confirmed: boolean) => void) | undefined>(undefined);
  const watchRef = useRef<(() => void) | undefined>(undefined);

  const stopWatch = useCallback(() => {
    watchRef.current?.();
    watchRef.current = undefined;
  }, []);

  const settle = useCallback(
    (confirmed: boolean) => {
      stopWatch();
      const resolver = resolverRef.current;
      resolverRef.current = undefined;
      setPending(undefined);
      resolver?.(confirmed);
    },
    [stopWatch],
  );

  // No listener and no open promise is left behind.
  useEffect(
    () => () => {
      stopWatch();
      resolverRef.current?.(false);
      resolverRef.current = undefined;
    },
    [stopWatch],
  );

  const request = useCallback(
    ({ selection, ...req }: ConfirmRequest) => {
      // Dismiss any prior open request as cancelled before opening a new one.
      stopWatch();
      resolverRef.current?.(false);
      setPending(selection ? { ...req, rows: selection() } : req);
      const promise = new Promise<boolean>((resolve) => {
        resolverRef.current = resolve;
      });
      const targetRemoved = (): void => {
        (api as unknown as WarningEmitter)._emitWarning?.({
          kind: "action-confirm-dismissed",
          actionId: req.actionId,
          reason: "target-removed",
          message: formatApiMessage(api as GridApi<TRow>, "bmesh.action.confirmDismissed", {
            actionId: req.actionId,
          }),
        });
        settle(false);
      };
      if (api && selection) {
        watchRef.current = api.subscribe(() => {
          const rows = selection();
          if (rows.count === 0 && !rows.isAllMatching) targetRemoved();
          else setPending((now) => (isSameRows(now?.rows, rows) ? now : { ...req, rows }));
        });
      }
      // Edge (c): a row-delete that removes the target while its dialog is open must auto-dismiss
      // the dialog without firing onClick, and emit a warning so callers can surface it.
      if (api && req.rowId !== undefined) {
        const rowId = req.rowId;
        const unsubscribe = api.subscribeRow(rowId, () => {
          if (api.getRow(rowId) !== undefined) return;
          if (watchRef.current === unsubscribe) targetRemoved();
        });
        watchRef.current = unsubscribe;
      }
      return promise;
    },
    [api, settle, stopWatch],
  );

  return {
    pending,
    request,
    resolve: settle,
    dismiss: () => settle(false),
    api: api as GridApi<unknown> | undefined,
  };
};
