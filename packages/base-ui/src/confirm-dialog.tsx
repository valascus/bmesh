import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { ConfirmDialogState } from "@hbfs-grid/react";

export interface HBFSGridConfirmDialogProps {
  state: ConfirmDialogState;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export const HBFSGridConfirmDialog = ({
  state,
  title = "Confirm action",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
}: HBFSGridConfirmDialogProps) => {
  const open = state.pending !== undefined;
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) state.resolve(false);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop data-hbfs-grid-confirm-backdrop="" />
        <AlertDialog.Popup data-hbfs-grid-confirm-dialog="">
          <AlertDialog.Title>{title}</AlertDialog.Title>
          <AlertDialog.Description>{state.pending?.label}</AlertDialog.Description>
          <div className="hbfs-grid-confirm-actions">
            <button type="button" onClick={() => state.resolve(false)}>
              {cancelLabel}
            </button>
            <button
              type="button"
              className={
                state.pending?.tone ? `hbfs-grid-cell-tone-${state.pending.tone}` : undefined
              }
              onClick={() => state.resolve(true)}
            >
              {confirmLabel}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
};
