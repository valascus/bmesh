import type { ReactNode, UIEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { computeRenderRowMetrics, type RenderRow } from "@hbfs-grid/core";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { useRowElementMap } from "../intent/row-element-map";
import type { HBFSGridSlots, DetailRendererContext } from "../types/hbfs-grid-props";
import { RowPool } from "./row-pool";

export interface ViewportProps<TRow = unknown> {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
  renderDetail?: ((context: DetailRendererContext<TRow>) => ReactNode) | undefined;
  detailRowEstimatedHeight?: number | undefined;
  detailRowMinHeight?: number | undefined;
  detailRowMaxHeight?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: HBFSGridSlots<TRow>["requestConfirm"] | undefined;
}

const DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT = 96;

const getAnchorRowId = <TRow,>(rows: readonly RenderRow<TRow>[]): string | undefined => {
  for (const row of rows) {
    if (row.kind !== "detail") return row.rowId;
  }
  return rows[0]?.rowId;
};

export const Viewport = <TRow,>({
  interactions,
  prefetchColumns = 3,
  renderDetail,
  detailRowEstimatedHeight = DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT,
  detailRowMinHeight,
  detailRowMaxHeight,
  actionsDisplayMax,
  requestConfirm,
}: ViewportProps<TRow>) => {
  const api = useGridApiContext<TRow>();
  const snapshot = useGridSnapshot(api);
  const containerRef = useRef<HTMLDivElement>(null);
  const rowMap = useRowElementMap();
  const anchorRef = useRef<
    | {
        rowId: string;
        top: number;
        scrollTop: number;
        totalHeight: number;
      }
    | undefined
  >(undefined);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const updateSize = () => {
      api.setViewport({
        containerHeight: element.clientHeight,
        containerWidth: element.clientWidth,
      });
    };

    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [api]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    // Only push core->DOM when they diverge (programmatic scroll). User scrolls already match.
    if (element.scrollTop !== snapshot.viewport.scrollTop) {
      element.scrollTop = snapshot.viewport.scrollTop;
    }
  }, [snapshot.viewport.scrollTop]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const scrollTop = event.currentTarget.scrollTop;
    const scrollLeft = event.currentTarget.scrollLeft;
    api.setViewport({ scrollTop, scrollLeft });
  };

  const rowMetrics = useMemo(
    () =>
      snapshot.renderRowMetrics ??
      computeRenderRowMetrics(snapshot.rows, (row: RenderRow<TRow>) =>
        row.kind === "detail" ? detailRowEstimatedHeight : snapshot.viewport.rowHeight,
      ),
    [
      detailRowEstimatedHeight,
      snapshot.renderRowMetrics,
      snapshot.rows,
      snapshot.viewport.rowHeight,
    ],
  );

  useLayoutEffect(() => {
    const viewportElement = containerRef.current;
    if (!viewportElement) return;

    const previous = anchorRef.current;
    if (previous && previous.scrollTop === snapshot.viewport.scrollTop) {
      const previousAnchorElement = rowMap.get(previous.rowId);
      if (previousAnchorElement) {
        const top = previousAnchorElement.getBoundingClientRect().top;
        const delta = top - previous.top;
        if (delta !== 0 && previous.totalHeight !== rowMetrics.totalHeight) {
          viewportElement.scrollTop += delta;
          api.setViewport({
            scrollTop: viewportElement.scrollTop,
            scrollLeft: viewportElement.scrollLeft,
          });
        }
      }
    }

    const anchorRowId = getAnchorRowId(snapshot.rows);
    const anchorElement = anchorRowId ? rowMap.get(anchorRowId) : undefined;
    anchorRef.current =
      anchorRowId && anchorElement
        ? {
            rowId: anchorRowId,
            top: anchorElement.getBoundingClientRect().top,
            scrollTop: snapshot.viewport.scrollTop,
            totalHeight: rowMetrics.totalHeight,
          }
        : undefined;
  }, [api, rowMap, rowMetrics.totalHeight, snapshot.rows, snapshot.viewport.scrollTop]);

  const knownTotalHeight =
    snapshot.scrollHeight ??
    (snapshot.totalCount !== undefined ? snapshot.totalCount * snapshot.viewport.rowHeight : 0);
  const innerHeight = Math.max(
    knownTotalHeight,
    (snapshot.rowsStartOffset ?? snapshot.rowsStartIndex * snapshot.viewport.rowHeight) +
      rowMetrics.totalHeight,
  );
  const innerWidth = snapshot.columnLayout.totalWidth;

  return (
    <div
      ref={containerRef}
      className="hbfs-grid-viewport"
      role="rowgroup"
      tabIndex={0}
      onScroll={handleScroll}
      onKeyDown={interactions.onViewportKeyDown}
    >
      <div className="hbfs-grid-viewport-spacer" style={{ height: innerHeight, width: innerWidth }}>
        <RowPool<TRow>
          interactions={interactions}
          prefetchColumns={prefetchColumns}
          renderDetail={renderDetail}
          detailRowEstimatedHeight={detailRowEstimatedHeight}
          detailRowMinHeight={detailRowMinHeight}
          detailRowMaxHeight={detailRowMaxHeight}
          actionsDisplayMax={actionsDisplayMax}
          requestConfirm={requestConfirm}
        />
      </div>
    </div>
  );
};
