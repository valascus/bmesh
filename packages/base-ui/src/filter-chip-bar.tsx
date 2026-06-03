import type { GridToolbarContext } from "@hbfs-grid/react";
import { formatChipLabel } from "@hbfs-grid/react";
import { defaultFilterMessages } from "./filter-messages";

export interface DefaultFilterChipBarProps<TRow> {
  context: GridToolbarContext<TRow>;
}

const allColumns = <TRow,>(context: GridToolbarContext<TRow>) => [
  ...context.snapshot.columnLayout.visibleStart,
  ...context.snapshot.columnLayout.visibleMain,
  ...context.snapshot.columnLayout.visibleEnd,
  ...context.snapshot.columnLayout.hidden,
];

export const DefaultFilterChipBar = <TRow,>({ context }: DefaultFilterChipBarProps<TRow>) => {
  const filters = context.columnFilters ?? {};
  const columns = new Map(allColumns(context).map((column) => [column.id, column] as const));
  const entries = Object.entries(filters);
  if (entries.length === 0) return null;
  // TODO: replace Date.now() with the grid's scheduler clock when a chip-reachable
  // formatter starts reading ctx.now (relative time, "Today/Yesterday", etc.).
  const formatContext = {
    locale: context.snapshot.locale ?? "en-US",
    messages: context.snapshot.messages ?? {},
    now: () => Date.now(),
  };

  return (
    <div className="hbfs-grid-filter-chip-bar">
      {entries.map(([columnId, model]) => {
        const column = columns.get(columnId);
        if (!column) return null;
        return (
          <span className="hbfs-grid-filter-chip" key={columnId}>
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
