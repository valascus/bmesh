import type { GridToolbarContext } from "@hbfs-grid/react";

export interface HBFSGridBulkToolbarProps<TRow> {
  context: GridToolbarContext<TRow>;
}

export const HBFSGridBulkToolbar = <TRow,>({ context }: HBFSGridBulkToolbarProps<TRow>) => {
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
    ? messages("hbfs-grid.bulk.allMatching", "All matching rows selected")
    : messages("hbfs-grid.bulk.count", `${selection.count ?? 0} selected`);

  return (
    <div
      className="hbfs-grid-bulk-toolbar"
      role="region"
      aria-label={messages("hbfs-grid.bulk.label", "Bulk actions")}
    >
      <span className="hbfs-grid-toolbar-selection">{countLabel}</span>
      {bulkActions.map((action) => {
        const { visible, disabled } = resolveBulkAction(action);
        if (!visible) return null;
        const pending = isBulkActionPending(action.id);
        return (
          <button
            key={action.id}
            type="button"
            data-hbfs-grid-action-id={action.id}
            className={action.tone ? `hbfs-grid-cell-tone-${action.tone}` : undefined}
            disabled={disabled || pending}
            aria-busy={pending ? "true" : undefined}
            onClick={() => runBulkAction(action)}
          >
            {action.label}
          </button>
        );
      })}
      <button type="button" className="hbfs-grid-bulk-clear" onClick={() => selection.clear()}>
        {messages("hbfs-grid.bulk.clear", "Clear")}
      </button>
    </div>
  );
};
