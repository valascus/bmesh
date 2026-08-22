import type { GridToolbarContext } from "@bmesh/react";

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
  if (!selection.isAllMatching && (selection.count ?? 0) === 0) return null;

  const countLabel = selection.isAllMatching
    ? messages("bmesh.bulk.allMatching", "All matching rows selected")
    : messages("bmesh.bulk.count", `${selection.count ?? 0} selected`);

  return (
    <div
      className="bmesh-bulk-toolbar"
      role="region"
      aria-label={messages("bmesh.bulk.label", "Bulk actions")}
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
        {messages("bmesh.bulk.clear", "Clear")}
      </button>
    </div>
  );
};
