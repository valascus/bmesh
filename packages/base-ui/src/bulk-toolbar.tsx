import type { GridToolbarContext } from "@bgrid/react";

export interface BGridBulkToolbarProps<TRow> {
  context: GridToolbarContext<TRow>;
}

export const BGridBulkToolbar = <TRow,>({ context }: BGridBulkToolbarProps<TRow>) => {
  const {
    selection,
    bulkActions,
    runBulkAction,
    resolveBulkAction,
    isBulkActionPending,
    messages,
  } = context;
  if (!selection.isAllMatching && (selection.count ?? 0) === 0) return null;

  const countLabel = selection.isAllMatching
    ? messages("bgrid.bulk.allMatching", "All matching rows selected")
    : messages("bgrid.bulk.count", `${selection.count ?? 0} selected`);

  return (
    <div
      className="bgrid-bulk-toolbar"
      role="region"
      aria-label={messages("bgrid.bulk.label", "Bulk actions")}
    >
      <span className="bgrid-toolbar-selection">{countLabel}</span>
      {bulkActions.map((action) => {
        const { visible, disabled } = resolveBulkAction(action);
        if (!visible) return null;
        const pending = isBulkActionPending(action.id);
        return (
          <button
            key={action.id}
            type="button"
            data-bgrid-action-id={action.id}
            className={action.tone ? `bgrid-cell-tone-${action.tone}` : undefined}
            disabled={disabled || pending}
            aria-busy={pending ? "true" : undefined}
            onClick={() => runBulkAction(action)}
          >
            {action.label}
          </button>
        );
      })}
      <button type="button" className="bgrid-bulk-clear" onClick={() => selection.clear()}>
        {messages("bgrid.bulk.clear", "Clear")}
      </button>
    </div>
  );
};
