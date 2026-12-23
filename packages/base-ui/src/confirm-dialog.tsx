import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useShellMessages, type ConfirmDialogState } from "@bmesh/react";

export interface BMeshConfirmDialogProps {
  state: ConfirmDialogState;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export const BMeshConfirmDialog = ({
  state,
  title,
  confirmLabel,
  cancelLabel,
}: BMeshConfirmDialogProps) => {
  const format = useShellMessages(state.api);
  const rows = state.pending?.rows;
  const open = state.pending !== undefined;
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) state.resolve(false);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop data-bmesh-confirm-backdrop="" />
        <AlertDialog.Popup data-bmesh-confirm-dialog="">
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
