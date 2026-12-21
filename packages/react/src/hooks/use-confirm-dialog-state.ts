import { useCallback, useRef, useState } from "react";
import type { GridApi, GridWarningEvent } from "@bmesh/core";
import { formatApiMessage } from "../i18n/format-api-message";
import type { ConfirmTone } from "../interactions/run-row-action";

interface WarningEmitter {
  _emitWarning?: (event: GridWarningEvent) => void;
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
}

export interface ConfirmDialogState {
  pending: ConfirmRequest | undefined;
  request: (req: ConfirmRequest) => Promise<boolean>;
  resolve: (confirmed: boolean) => void;
  /** Force-close (e.g. the target row was deleted) — resolves the open request as `false`. */
  dismiss: () => void;
}

export const useConfirmDialogState = <TRow = unknown>(api?: GridApi<TRow>): ConfirmDialogState => {
  const [pending, setPending] = useState<ConfirmRequest | undefined>(undefined);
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

  const request = useCallback(
    (req: ConfirmRequest) => {
      // Dismiss any prior open request as cancelled before opening a new one.
      stopWatch();
      resolverRef.current?.(false);
      setPending(req);
      const promise = new Promise<boolean>((resolve) => {
        resolverRef.current = resolve;
      });
      // Edge (c): a row-delete that removes the target while its dialog is open must auto-dismiss
      // the dialog without firing onClick, and emit a warning so callers can surface it.
      if (api && req.rowId !== undefined) {
        const rowId = req.rowId;
        const unsubscribe = api.subscribeRow(rowId, () => {
          if (api.getRow(rowId) !== undefined) return;
          if (watchRef.current === unsubscribe) {
            (api as unknown as WarningEmitter)._emitWarning?.({
              kind: "action-confirm-dismissed",
              actionId: req.actionId,
              reason: "target-removed",
              message: formatApiMessage(api, "bmesh.action.confirmDismissed", {
                actionId: req.actionId,
              }),
            });
            settle(false);
          }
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
  };
};
