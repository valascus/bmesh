import { useEffect, useRef, useState } from "react";
import type { GridApi } from "@hbfs-grid/core";
import { computeAriaColCount, gridAriaAttrs, resolveGridRole } from "../aria/aria-attrs";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import {
  createDebouncedAnnouncer,
  formatLiveAnnouncement,
  formatLoadedRowsAnnouncement,
  formatLoadingAnnouncement,
  formatRangeSelectedAnnouncement,
  getSelectedRowCount,
  rangeCellCount,
} from "../interactions/live-announcements";
import { useGridInteractions } from "../interactions/use-grid-interactions";
import { getVisibleColumnIds } from "../interactions/visible-cell-navigation";
import { RowElementMapProvider } from "../intent/row-element-map";
import { usePendingIntents } from "../intent/pending-intents";
import type { HBFSGridSlots } from "../types/hbfs-grid-props";
import { Header } from "./header";
import { PinnedRowPanel } from "./pinned-row-panel";
import { isGridBusy, renderGridOverlay } from "./slots";
import { Viewport } from "./viewport";

export interface GridViewProps<TRow> {
  api: GridApi<TRow>;
  slots: HBFSGridSlots<TRow>;
  prefetchColumns?: number | undefined;
}

export const GridView = <TRow,>({ api, slots, prefetchColumns = 3 }: GridViewProps<TRow>) => {
  const snapshot = useGridSnapshot(api);
  const [rowMap] = useState(() => new Map<string, HTMLElement>());
  const [liveMessage, setLiveMessage] = useState("");
  const announcedInitialLoad = useRef(false);
  const interactions = useGridInteractions(api, {
    hasDetailRows: slots.renderDetail !== undefined,
    onAnnounce: setLiveMessage,
  });
  usePendingIntents(api, rowMap);

  useEffect(() => {
    if (snapshot.queryState.kind === "loading" && !announcedInitialLoad.current) {
      // Let the live region mount before the initial loading text is inserted.
      const timeout = setTimeout(() => {
        if (!announcedInitialLoad.current) {
          setLiveMessage(
            formatLoadingAnnouncement({ messages: snapshot.messages, locale: snapshot.locale }),
          );
        }
      }, 0);
      return () => clearTimeout(timeout);
    }
    if (snapshot.queryState.kind === "success" && !announcedInitialLoad.current) {
      announcedInitialLoad.current = true;
      const rowCount = snapshot.totalCount ?? snapshot.rows.length;
      setLiveMessage(
        formatLoadedRowsAnnouncement(rowCount, {
          messages: snapshot.messages,
          locale: snapshot.locale,
        }),
      );
    }
    return undefined;
  }, [snapshot.messages, snapshot.queryState.kind, snapshot.rows.length, snapshot.totalCount]);

  useEffect(() => {
    const announcer = createDebouncedAnnouncer(250, setLiveMessage);
    const unsubscribeSort = api.events.sortChange.subscribe((event) => {
      const current = api.getSnapshot();
      announcer.announce(
        formatLiveAnnouncement(
          { kind: "sortChanged", sort: event.sort },
          { messages: current.messages, locale: current.locale },
        ),
      );
    });
    const unsubscribeSelection = api.events.selectionChange.subscribe((event) => {
      const current = api.getSnapshot();
      if (event.selection.kind === "explicit" && event.selection.ranges?.[0]) {
        announcer.announce(
          formatRangeSelectedAnnouncement(
            rangeCellCount(
              event.selection.ranges[0],
              current.rowIdByIndex,
              getVisibleColumnIds(current),
            ),
            { messages: current.messages, locale: current.locale },
          ),
        );
        return;
      }

      announcer.announce(
        formatLiveAnnouncement(
          {
            kind: "selectedRows",
            rowCount: getSelectedRowCount(event.selection, current.totalCount),
            allMatching: event.selection.kind === "all-matching",
          },
          { messages: current.messages, locale: current.locale },
        ),
      );
    });
    return () => {
      unsubscribeSort();
      unsubscribeSelection();
      announcer.cancel();
    };
  }, [api]);

  useEffect(() => {
    if (
      liveMessage === "" ||
      (!announcedInitialLoad.current &&
        liveMessage ===
          formatLoadingAnnouncement({ messages: snapshot.messages, locale: snapshot.locale }))
    ) {
      return;
    }
    const timeout = setTimeout(() => setLiveMessage(""), 1_000);
    return () => clearTimeout(timeout);
  }, [liveMessage, snapshot.messages]);

  const colCount = computeAriaColCount({
    start: snapshot.columnLayout.visibleStart.length,
    main: snapshot.columnLayout.visibleMain.length,
    end: snapshot.columnLayout.visibleEnd.length,
  });
  const overlay = renderGridOverlay({
    queryState: snapshot.queryState,
    rowCount: snapshot.rows.length,
    slots,
  });
  const showViewport = !(snapshot.rows.length === 0 && overlay != null);

  // Root role is derived from the stable row model, not from currently-mounted rows: a grid with
  // grouping active or detail rows configured is a treegrid (so row aria-expanded/aria-level are
  // valid ARIA); a flat grid stays a grid. data-hbfs-grid-root is the stable internal root selector.
  const role = resolveGridRole({
    hasDetailRows: slots.renderDetail !== undefined,
    grouped: (api.getState().groupBy?.length ?? 0) > 0,
  });

  return (
    <RowElementMapProvider value={rowMap}>
      <>
        <div
          className="hbfs-grid"
          role={role}
          data-hbfs-grid-root=""
          {...gridAriaAttrs({
            totalCount: snapshot.totalCount,
            colCount,
            busy: isGridBusy(snapshot.queryState),
            pinnedTopCount: snapshot.pinnedTop.length,
            pinnedBottomCount: snapshot.pinnedBottom.length,
          })}
        >
          <Header<TRow>
            prefetchColumns={prefetchColumns}
            slots={slots}
            onAnnounce={setLiveMessage}
          />
          <PinnedRowPanel
            position="top"
            rows={snapshot.pinnedTop}
            snapshot={snapshot}
            getRowId={(row) => api.getRowId(row)}
            prefetchColumns={prefetchColumns}
          />
          {showViewport ? (
            <Viewport<TRow>
              interactions={interactions}
              prefetchColumns={prefetchColumns}
              renderDetail={slots.renderDetail}
              detailRowEstimatedHeight={slots.detailRowEstimatedHeight}
              detailRowMinHeight={slots.detailRowMinHeight}
              detailRowMaxHeight={slots.detailRowMaxHeight}
              actionsDisplayMax={slots.actionsDisplayMax}
              requestConfirm={slots.requestConfirm}
            />
          ) : null}
          <PinnedRowPanel
            position="bottom"
            rows={snapshot.pinnedBottom}
            snapshot={snapshot}
            getRowId={(row) => api.getRowId(row)}
            prefetchColumns={prefetchColumns}
          />
          {overlay}
        </div>
        <div className="hbfs-grid-status" role="status" aria-live="polite">
          {liveMessage}
        </div>
      </>
    </RowElementMapProvider>
  );
};
