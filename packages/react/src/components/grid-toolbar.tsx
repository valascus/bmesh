import type { ReactNode } from "react";
import { useMemo, useReducer } from "react";
import type { BulkAction, GridApi } from "@hbfs-grid/core";
import { getSelectedRowCount, resolveBulkActionState } from "@hbfs-grid/core";
import { createActionRunner } from "../interactions/action-runner";
import { readMessage } from "../i18n/read-message";
import { formatLiveAnnouncement } from "../interactions/live-announcements";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import type {
  GridToolbarContext,
  GridToolbarSelectionContext,
  MessageReader,
} from "../types/hbfs-grid-props";

export interface HBFSGridToolbarProps<TRow> {
  api: GridApi<TRow>;
  bulkActions?: readonly BulkAction<TRow>[];
  /** When supplied, a bulk action's completion is announced through this live-region setter. */
  onAnnounce?: (message: string) => void;
  renderStart?: (context: GridToolbarContext<TRow>) => ReactNode;
  renderEnd?: (context: GridToolbarContext<TRow>) => ReactNode;
}

export const HBFSGridToolbar = <TRow,>({
  api,
  bulkActions = [],
  onAnnounce,
  renderStart,
  renderEnd,
}: HBFSGridToolbarProps<TRow>) => {
  const snapshot = useGridSnapshot(api);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const runner = useMemo(
    () => createActionRunner<TRow>({ api, onPendingChange: () => bump() }),
    [api],
  );
  const messages: MessageReader = (key, fallback) => readMessage(snapshot.messages, key, fallback);
  const precision = api.getCapabilities().totalCount;
  const { count } = getSelectedRowCount(snapshot.selection, snapshot.totalCount, precision);
  const ctxRow = { gridApi: api, refresh: () => api.refetch(), closeMenu: () => {} };

  const selection: GridToolbarSelectionContext<TRow> = {
    selection: snapshot.selection,
    count,
    precision: snapshot.selection.kind === "explicit" ? "exact" : precision,
    isAllMatching: snapshot.selection.kind === "all-matching",
    clear: () => api.setSelection({ kind: "explicit", rowIds: new Set() }),
  };

  const context: GridToolbarContext<TRow> = {
    api,
    snapshot,
    messages,
    columnFilters: snapshot.columnFilters,
    clearAllColumnFilters: () => api.clearAllColumnFilters(),
    selection,
    bulkActions,
    runBulkAction: (action, closeMenu) => {
      void runner
        .runBulk(action, api.getSnapshot().selection, closeMenu ?? (() => {}))
        .then((succeeded) => {
          // Only announce success when the action actually completed. A rejected onClick already
          // emits an `action-failed` warning via the runner; announcing success too would be a lie.
          if (!succeeded) return;
          onAnnounce?.(
            formatLiveAnnouncement(
              { kind: "bulkActionRun", label: action.label, rowCount: count },
              { messages: snapshot.messages, locale: snapshot.locale },
            ),
          );
        });
    },
    resolveBulkAction: (action) => resolveBulkActionState(action, snapshot.selection, ctxRow),
    isBulkActionPending: (actionId) => runner.isPending(actionId),
  };

  return (
    <div
      className="hbfs-grid-toolbar"
      role="toolbar"
      aria-label={messages("toolbar.label", "Grid toolbar")}
    >
      <div className="hbfs-grid-toolbar-start">{renderStart?.(context)}</div>
      <div className="hbfs-grid-toolbar-end">{renderEnd?.(context)}</div>
    </div>
  );
};
