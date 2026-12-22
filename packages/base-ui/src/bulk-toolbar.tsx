import type { GridToolbarContext } from "@bmesh/react";
import { catalogText } from "./catalog-text";
import { countMessage } from "./count-message";

export interface BMeshBulkToolbarProps<TRow> {
  context: GridToolbarContext<TRow>;
}

export const BMeshBulkToolbar = <TRow,>({ context }: BMeshBulkToolbarProps<TRow>) => {
  const {
    selection,
    bulkActions,
    runBulkAction,
    resolveBulkAction,
    isBulkActionPending,
    messages,
  } = context;
  if (!selection.resolving && !selection.isAllMatching && selection.count === 0) return null;

  const countLabel = selection.resolving
    ? catalogText(messages, "grid.rangeResolving")
    : selection.isAllMatching
      ? catalogText(messages, "bmesh.bulk.allMatching")
      : catalogText(messages, countMessage(selection.precision), { count: selection.count ?? 0 });

  return (
    <div
      className="bmesh-bulk-toolbar"
      role="region"
      aria-label={catalogText(messages, "bmesh.bulk.label")}
    >
      <span className="bmesh-toolbar-selection">{countLabel}</span>
      {bulkActions.map((action) => {
        const { visible, disabled } = resolveBulkAction(action);
        if (!visible) return null;
        const pending = isBulkActionPending(action.id);
        return (
          <button
            key={action.id}
            type="button"
            data-bmesh-action-id={action.id}
            className={action.tone ? `bmesh-cell-tone-${action.tone}` : undefined}
            disabled={disabled || pending}
            aria-busy={pending ? "true" : undefined}
            onClick={() => runBulkAction(action)}
          >
            {action.label}
          </button>
        );
      })}
      <button type="button" className="bmesh-bulk-clear" onClick={() => selection.clear()}>
        {catalogText(messages, "bmesh.bulk.clear")}
      </button>
    </div>
  );
};
