import type { GridToolbarContext } from "@bmesh/react";
import { formatChipLabel } from "@bmesh/react";
import { defaultFilterMessages } from "./filter-messages";

export interface DefaultFilterChipBarProps<TRow> {
  context: GridToolbarContext<TRow>;
}

const allColumns = <TRow,>(context: GridToolbarContext<TRow>) => [
  ...context.columnLayout.visibleStart,
  ...context.columnLayout.visibleMain,
  ...context.columnLayout.visibleEnd,
  ...context.columnLayout.hidden,
];

export const DefaultFilterChipBar = <TRow,>({ context }: DefaultFilterChipBarProps<TRow>) => {
  const filters = context.columnFilters ?? {};
  const columns = new Map(allColumns(context).map((column) => [column.id, column] as const));
  const entries = Object.entries(filters);
  if (entries.length === 0) return null;
  const { formatContext } = context;

  return (
    <div className="bmesh-filter-chip-bar">
      {entries.map(([columnId, model]) => {
        const column = columns.get(columnId);
        if (!column) return null;
        return (
          <span className="bmesh-filter-chip" key={columnId}>
            <span>
              {formatChipLabel({
                column,
                model,
                formatContext,
                messages: context.messages,
              })}
            </span>
            <button
              type="button"
              aria-label={context.messages(
                "filter.chip.removeLabel",
                defaultFilterMessages["filter.chip.removeLabel"],
              )}
              onClick={() => context.api.setColumnFilter(columnId, null)}
            >
              ×
            </button>
          </span>
        );
      })}
      <button type="button" onClick={context.clearAllColumnFilters}>
        {context.messages("filter.clearAll", defaultFilterMessages["filter.clearAll"])}
      </button>
    </div>
  );
};
