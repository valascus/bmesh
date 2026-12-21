import { useEffect, useRef, useState } from "react";
import type { GridApi, GridQueryState, GridSnapshot } from "@bmesh/core";
import { computeAriaColCount, gridAriaAttrs, resolveGridRole } from "../aria/aria-attrs";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { shallowEqual, useSnapshotSelector as useGridSelector } from "../hooks/use-grid-selector";
import {
  createDebouncedAnnouncer,
  formatLiveAnnouncement,
  formatLoadedRowsAnnouncement,
  formatLoadingAnnouncement,
  formatRangeSelectedAnnouncement,
  getSelectedRowCount,
  rangeCellCount,
} from "../interactions/live-announcements";
import { createLiveRegion } from "../interactions/announcer";
import { useGridInteractions } from "../interactions/use-grid-interactions";
import { getVisibleColumnIds } from "../interactions/visible-cell-navigation";
import { RowElementMapProvider } from "../intent/row-element-map";
import { usePendingIntents } from "../intent/pending-intents";
import type { BMeshSlots } from "../types/bmesh-props";
import { Header } from "./header";
import { PinnedRowPanel } from "./pinned-row-panel";
import { isGridBusy, renderGridOverlay } from "./slots";
import { createScrollXController, ScrollXProvider } from "./horizontal-window";
import { Viewport } from "./viewport";

export interface GridViewProps<TRow> {
  api: GridApi<TRow>;
  slots: BMeshSlots<TRow>;
  prefetchColumns?: number | undefined;
  /** Accessible name of the grid element (parts skeleton, `BMesh.Grid`). */
  aria?: { "aria-label"?: string | undefined; "aria-labelledby"?: string | undefined } | undefined;
}

/**
 * Query state without the per-frame churn: a new `success` object with the same kind/key/error is
 * treated as equal, so chrome does not re-render on every projection.
 */
const sameQueryState = <TRow,>(a: GridQueryState<TRow>, b: GridQueryState<TRow>): boolean => {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  const left = a as { viewQueryKey?: string; error?: unknown };
  const right = b as { viewQueryKey?: string; error?: unknown };
  return left.viewQueryKey === right.viewQueryKey && left.error === right.error;
};

const selectChrome = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  queryState: snapshot.queryState,
  totalCount: snapshot.totalCount,
  rowCount: snapshot.rows.length,
  startCount: snapshot.columnLayout.visibleStart.length,
  mainCount: snapshot.columnLayout.visibleMain.length,
  endCount: snapshot.columnLayout.visibleEnd.length,
  pinnedTop: snapshot.pinnedTop,
  pinnedBottom: snapshot.pinnedBottom,
  messages: snapshot.messages,
  locale: snapshot.locale,
});

type ChromeSlice<TRow> = ReturnType<typeof selectChrome<TRow>>;

const sameChrome = <TRow,>(a: ChromeSlice<TRow>, b: ChromeSlice<TRow>): boolean =>
  sameQueryState(a.queryState, b.queryState) &&
  shallowEqual({ ...a, queryState: undefined }, { ...b, queryState: undefined });

/** Pinned rows are rare; when present they follow the whole snapshot (layout, formats, counts). */
const ConnectedPinnedRowPanel = <TRow,>({
  api,
  position,
  prefetchColumns,
}: {
  api: GridApi<TRow>;
  position: "top" | "bottom";
  prefetchColumns: number;
}) => {
  const snapshot = useGridSnapshot(api);
  return (
    <PinnedRowPanel
      position={position}
      rows={position === "top" ? snapshot.pinnedTop : snapshot.pinnedBottom}
      snapshot={snapshot}
      getRowId={(row) => api.getRowId(row)}
      prefetchColumns={prefetchColumns}
    />
  );
};

export const GridView = <TRow,>({ api, slots, prefetchColumns = 3, aria }: GridViewProps<TRow>) => {
  // Chrome re-renders on query state, counts, column counts, pinned rows and messages only —
  // never on scroll offsets, selection or focus (INV-9).
  const snapshot = useGridSelector(api, selectChrome<TRow>, sameChrome);
  const [rowMap] = useState(() => new Map<string, HTMLElement>());
  const [scrollX] = useState(createScrollXController);
  // The live region is written imperatively (DV-00-8): announcements and their timers never
  // commit React state, so they cannot add commits to an unrelated interaction.
  const [liveRegion] = useState(createLiveRegion);
  const announce = liveRegion.say;
  const announcedInitialLoad = useRef(false);
  const rowsShownForKeyRef = useRef<string | undefined>(undefined);
  const interactions = useGridInteractions(api, {
    hasDetailRows: slots.renderDetail !== undefined,
    onAnnounce: announce,
  });
  usePendingIntents(api, rowMap);

  useEffect(() => () => liveRegion.dispose(), [liveRegion]);

  useEffect(() => {
    if (announcedInitialLoad.current) return;
    if (snapshot.queryState.kind === "loading") {
      // Deferred so the region is in the accessibility tree before its text changes; the
      // loading text stays until the first load completes.
      liveRegion.say(
        formatLoadingAnnouncement({ messages: snapshot.messages, locale: snapshot.locale }),
        { defer: true, sticky: true },
      );
      return;
    }
    if (snapshot.queryState.kind === "success") {
      announcedInitialLoad.current = true;
      const rowCount = snapshot.totalCount ?? snapshot.rowCount;
      liveRegion.say(
        formatLoadedRowsAnnouncement(rowCount, {
          messages: snapshot.messages,
          locale: snapshot.locale,
        }),
      );
    }
  }, [
    liveRegion,
    snapshot.messages,
    snapshot.queryState.kind,
    snapshot.rowCount,
    snapshot.totalCount,
  ]);

  useEffect(() => {
    const announcer = createDebouncedAnnouncer(250, announce);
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
  }, [api, announce]);

  const colCount = computeAriaColCount({
    start: snapshot.startCount,
    main: snapshot.mainCount,
    end: snapshot.endCount,
  });
  const overlay = renderGridOverlay({
    queryState: snapshot.queryState,
    rowCount: snapshot.rowCount,
    slots,
  });
  // Keep the scroller mounted while the window refills for the same query (rows evicted and
  // re-requested mid-scroll): unmounting it would drop the user's scroll position. A new query (or
  // the first load) still swaps the viewport for the loading/empty/error overlay.
  const viewQueryKey = (snapshot.queryState as { viewQueryKey?: string }).viewQueryKey;
  if (snapshot.rowCount > 0) rowsShownForKeyRef.current = viewQueryKey;
  const refillingSameQuery =
    viewQueryKey !== undefined && rowsShownForKeyRef.current === viewQueryKey;
  const showViewport = snapshot.rowCount > 0 || overlay == null || refillingSameQuery;

  // Root role is derived from the stable row model, not from currently-mounted rows: a grid with
  // grouping active or detail rows configured is a treegrid (so row aria-expanded/aria-level are
  // valid ARIA); a flat grid stays a grid. data-bmesh-root is the stable internal root selector.
  const role = resolveGridRole({
    hasDetailRows: slots.renderDetail !== undefined,
    grouped: (api.getState().groupBy?.length ?? 0) > 0,
  });

  return (
    <RowElementMapProvider value={rowMap}>
      <ScrollXProvider value={scrollX}>
        <>
          <div
            className="bmesh"
            role={role}
            data-bmesh-root=""
            aria-label={aria?.["aria-label"]}
            aria-labelledby={aria?.["aria-labelledby"]}
            {...gridAriaAttrs({
              totalCount: snapshot.totalCount,
              colCount,
              busy: isGridBusy(snapshot.queryState),
              pinnedTopCount: snapshot.pinnedTop.length,
              pinnedBottomCount: snapshot.pinnedBottom.length,
            })}
          >
            <Header<TRow> prefetchColumns={prefetchColumns} slots={slots} onAnnounce={announce} />
            {snapshot.pinnedTop.length > 0 ? (
              <ConnectedPinnedRowPanel api={api} position="top" prefetchColumns={prefetchColumns} />
            ) : null}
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
            {snapshot.pinnedBottom.length > 0 ? (
              <ConnectedPinnedRowPanel
                api={api}
                position="bottom"
                prefetchColumns={prefetchColumns}
              />
            ) : null}
            {overlay}
          </div>
          <div ref={liveRegion.attach} className="bmesh-status" role="status" aria-live="polite" />
        </>
      </ScrollXProvider>
    </RowElementMapProvider>
  );
};
