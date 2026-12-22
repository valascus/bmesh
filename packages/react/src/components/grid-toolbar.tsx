import type { ReactNode } from "react";
import { useMemo, useReducer } from "react";
import type { BulkAction, GridApi } from "@bmesh/core";
import { resolveBulkActionState } from "@bmesh/core";
import { createActionRunner } from "../interactions/action-runner";
import { isWholeMatch, shownCount } from "../selection/shown-count";
import { readMessage } from "../i18n/read-message";
import { formatLiveAnnouncement } from "../interactions/live-announcements";
import { shallowEqual, useSnapshotSelector as useGridSelector } from "../hooks/use-grid-selector";
import { usePortalContainer } from "../hooks/use-grid-options";
import type {
  GridToolbarContext,
  GridToolbarSelectionContext,
  MessageReader,
} from "../types/bmesh-props";

export interface BMeshToolbarProps<TRow> {
  api: GridApi<TRow>;
  bulkActions?: readonly BulkAction<TRow>[];
  /** When supplied, a bulk action's completion is announced through this live-region setter. */
  onAnnounce?: (message: string) => void;
  renderStart?: (context: GridToolbarContext<TRow>) => ReactNode;
  renderEnd?: (context: GridToolbarContext<TRow>) => ReactNode;
}

export const BMeshToolbar = <TRow,>({
  api,
  bulkActions = [],
  onAnnounce,
  renderStart,
  renderEnd,
}: BMeshToolbarProps<TRow>) => {
  // A slice, never the whole snapshot (§6.3): scroll and focus do not re-render the toolbar.
  const snapshot = useGridSelector(
    api,
    (current) => ({
      ...shownCount(api),
      messages: current.messages,
      locale: current.locale,
      selection: current.selection,
      resolving: current.rangeResolving === true,
      columnFilters: current.columnFilters,
      columnLayout: current.columnLayout,
    }),
    shallowEqual,
  );
  const portalContainer = usePortalContainer(api);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const runner = useMemo(
    () => createActionRunner<TRow>({ api, onPendingChange: () => bump() }),
    [api],
  );
  const messages: MessageReader = (key, fallback) => readMessage(snapshot.messages, key, fallback);
  const { count, precision } = snapshot;
  const ctxRow = { gridApi: api, refresh: () => api.refresh(), closeMenu: () => {} };

  const selection: GridToolbarSelectionContext<TRow> = {
    selection: snapshot.selection,
    count,
    precision,
    isAllMatching: isWholeMatch(snapshot.selection),
    resolving: snapshot.resolving,
    clear: () => api.clearSelection(),
  };

  const context: GridToolbarContext<TRow> = {
    api,
    portalContainer,
    messages,
    columnLayout: snapshot.columnLayout,
    // TODO: the grid's clock option (§7.6) once chip formatters read ctx.now.
    formatContext: {
      locale: snapshot.locale ?? "en-US",
      messages: snapshot.messages ?? {},
      now: () => Date.now(),
    },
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
              {
                kind: "bulkActionRun",
                label: action.label,
                rowCount: precision === "exact" ? count : undefined,
              },
              { messages: snapshot.messages, locale: snapshot.locale },
            ),
          );
        });
    },
    // Until a Shift-range is known, an action would run on the rows from before it.
    resolveBulkAction: (action) => {
      const state = resolveBulkActionState(action, snapshot.selection, ctxRow);
      return snapshot.resolving ? { ...state, disabled: true } : state;
    },
    isBulkActionPending: (actionId) => runner.isPending(actionId),
  };

  return (
    <div
      className="bmesh-toolbar"
      role="toolbar"
      aria-label={messages("toolbar.label", "Grid toolbar")}
    >
      <div className="bmesh-toolbar-start">{renderStart?.(context)}</div>
      <div className="bmesh-toolbar-end">{renderEnd?.(context)}</div>
    </div>
  );
};
