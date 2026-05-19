import type { ReactNode } from "react";
import type { GridApi } from "@bgrid/core";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import type { GridToolbarContext, MessageReader } from "../types/bgrid-props";

export interface BGridToolbarProps<TRow> {
  api: GridApi<TRow>;
  renderStart?: (context: GridToolbarContext<TRow>) => ReactNode;
  renderEnd?: (context: GridToolbarContext<TRow>) => ReactNode;
}

export const BGridToolbar = <TRow,>({ api, renderStart, renderEnd }: BGridToolbarProps<TRow>) => {
  const snapshot = useGridSnapshot(api);
  const messages: MessageReader = (key, fallback) => snapshot.messages?.[key] ?? fallback;
  const context: GridToolbarContext<TRow> = {
    api,
    snapshot,
    messages,
    columnFilters: snapshot.columnFilters,
    clearAllColumnFilters: () => api.clearAllColumnFilters(),
  };

  return (
    <div
      className="bgrid-toolbar"
      role="toolbar"
      aria-label={messages("toolbar.label", "Grid toolbar")}
    >
      <div className="bgrid-toolbar-start">{renderStart?.(context)}</div>
      <div className="bgrid-toolbar-end">{renderEnd?.(context)}</div>
    </div>
  );
};
