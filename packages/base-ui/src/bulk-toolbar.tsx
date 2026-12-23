import type { GridToolbarContext } from "@bmesh/react";
import { useId } from "react";
import { catalogText } from "./catalog-text";
import { countMessage } from "./count-message";
import { useFocusToGrid } from "./focus-grid";

export interface BMeshBulkToolbarProps<TRow> {
  context: GridToolbarContext<TRow>;
}

const BulkBar = <TRow,>({ context }: BMeshBulkToolbarProps<TRow>) => {
  const { api, selection, bulkActions, runBulkAction, resolveBulkAction, messages } = context;
  const id = useId();
  const ref = useFocusToGrid(api);
  const countLabel = selection.resolving
    ? catalogText(messages, "grid.rangeResolving")
    : selection.isAllMatching
      ? catalogText(messages, "bmesh.bulk.allMatching")
      : catalogText(messages, countMessage(selection.precision), { count: selection.count ?? 0 });

  return (
    <div
      ref={ref}
      className="bmesh-bulk-toolbar"
      role="region"
      aria-label={catalogText(messages, "bmesh.bulk.label")}
    >
      <span className="bmesh-toolbar-selection">{countLabel}</span>
      {bulkActions.map((action) => {
        const { visible, disabled, reason } = resolveBulkAction(action);
        if (!visible) return null;
        const pending = context.isBulkActionPending(action.id);
        // With a reason, or while it runs, the button keeps its focus and is read out.
        const isInert = pending || (disabled && reason !== undefined);
        const reasonId = disabled && reason !== undefined ? `${id}-${action.id}` : undefined;
        return (
          <span key={action.id} style={{ display: "contents" }}>
            <button
              type="button"
              data-bmesh-action-id={action.id}
              className={action.tone ? `bmesh-cell-tone-${action.tone}` : undefined}
              disabled={disabled && !isInert}
              aria-disabled={isInert || undefined}
              aria-busy={pending || undefined}
              aria-describedby={reasonId}
              title={disabled ? reason : undefined}
              onClick={() => {
                if (!isInert) runBulkAction(action);
              }}
            >
              {action.label}
            </button>
            {reasonId === undefined ? null : (
              <span id={reasonId} className="bmesh-visually-hidden">
                {reason}
              </span>
            )}
          </span>
        );
      })}
      <button type="button" className="bmesh-bulk-clear" onClick={() => selection.clear()}>
        {catalogText(messages, "bmesh.bulk.clear")}
      </button>
    </div>
  );
};

/** The bar of the selected rows. When it goes away with the focus in it, the grid gets the focus. */
export const BMeshBulkToolbar = <TRow,>({ context }: BMeshBulkToolbarProps<TRow>) => {
  const { resolving, isAllMatching, count } = context.selection;
  return resolving || isAllMatching || count !== 0 ? <BulkBar context={context} /> : null;
};
