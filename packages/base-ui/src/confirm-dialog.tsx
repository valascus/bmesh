import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { GridApi } from "@bmesh/core";
import { usePortalContainer, useShellMessages, type ConfirmDialogState } from "@bmesh/react";
import { useState } from "react";
import { directionOfGrid, themeOfGrid, type PopupTheme } from "./use-header-menu";

export interface BMeshConfirmDialogProps {
  state: ConfirmDialogState;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

/** Stands for the grid of a state that was made without one: it has no options. */
const NO_GRID = {} as GridApi<unknown>;

export const BMeshConfirmDialog = ({
  state,
  title,
  confirmLabel,
  cancelLabel,
}: BMeshConfirmDialogProps) => {
  const format = useShellMessages(state.api);
  const rows = state.pending?.rows;
  const open = state.pending !== undefined;
  const portalContainer = usePortalContainer(state.api ?? NO_GRID);
  // The dialog stands elsewhere in the page: it reads the direction where its grid is.
  const direction =
    open && state.api ? directionOfGrid(state.api, state.pending?.rowId) : undefined;
  // Read once per opening, and kept while it closes.
  const [theme, setTheme] = useState<PopupTheme>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && state.api) setTheme(themeOfGrid(state.api, portalContainer));
  }
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) state.resolve(false);
      }}
    >
      <AlertDialog.Portal container={portalContainer} {...theme}>
        <AlertDialog.Backdrop data-bmesh-confirm-backdrop="" />
        <AlertDialog.Popup data-bmesh-confirm-dialog="" dir={direction}>
          <AlertDialog.Title>{title ?? format("bmesh.confirm.title")}</AlertDialog.Title>
          <AlertDialog.Description>
            {state.pending?.label}
            {rows === undefined ? null : (
              <>
                {": "}
                {rows.count === undefined
                  ? format(
                      rows.isAllMatching ? "bmesh.bulk.allMatching" : "grid.selectedRowsUnknown",
                    )
                  : format(
                      rows.precision === "exact"
                        ? "grid.selectedRows"
                        : "grid.selectedRowsApproximate",
                      { rowCount: rows.count },
                      rows.count,
                    )}
              </>
            )}
          </AlertDialog.Description>
          <div className="bmesh-confirm-actions">
            <button type="button" onClick={() => state.resolve(false)}>
              {cancelLabel ?? format("bmesh.confirm.cancel")}
            </button>
            <button
              type="button"
              className={state.pending?.tone ? `bmesh-cell-tone-${state.pending.tone}` : undefined}
              onClick={() => state.resolve(true)}
            >
              {confirmLabel ?? format("bmesh.confirm.confirm")}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
};
