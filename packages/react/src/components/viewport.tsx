import type { ReactNode, UIEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { computeRenderRowMetrics, type GridSnapshot, type RenderRow } from "@bmesh/core";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { shallowEqual, useGridSelector } from "../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import type { BMeshSlots, DetailRendererContext } from "../types/bmesh-props";
import { useScrollXController } from "./horizontal-window";
import { RowPool } from "./row-pool";

const selectViewportSlice = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  scrollTop: snapshot.viewport.scrollTop,
  rowHeight: snapshot.viewport.rowHeight,
  rows: snapshot.rows,
  renderRowMetrics: snapshot.renderRowMetrics,
  rowsStartIndex: snapshot.rowsStartIndex,
  rowsStartOffset: snapshot.rowsStartOffset,
  scrollHeight: snapshot.scrollHeight,
  totalCount: snapshot.totalCount,
  totalWidth: snapshot.columnLayout.totalWidth,
});

export interface ViewportProps<TRow = unknown> {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
  renderDetail?: ((context: DetailRendererContext<TRow>) => ReactNode) | undefined;
  detailRowEstimatedHeight?: number | undefined;
  detailRowMinHeight?: number | undefined;
  detailRowMaxHeight?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: BMeshSlots<TRow>["requestConfirm"] | undefined;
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
  const view = useGridSelector(api, selectViewportSlice<TRow>, shallowEqual);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollX = useScrollXController();
  const anchorRef = useRef<
    | {
        rowId: string;
        /** Content offset (px from the top of the spacer) of the anchor row. */
        offset: number;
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
    scrollX?.set(element.scrollLeft);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [api, scrollX]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    // Only push core->DOM when they diverge (programmatic scroll). User scrolls already match.
    if (element.scrollTop !== view.scrollTop) {
      element.scrollTop = view.scrollTop;
    }
  }, [view.scrollTop]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const scrollTop = event.currentTarget.scrollTop;
    const scrollLeft = event.currentTarget.scrollLeft;
    scrollX?.set(scrollLeft);
    api.setViewport({ scrollTop, scrollLeft });
  };

  const rowMetrics = useMemo(
    () =>
      view.renderRowMetrics ??
      computeRenderRowMetrics(view.rows, (row: RenderRow<TRow>) =>
        row.kind === "detail" ? detailRowEstimatedHeight : view.rowHeight,
      ),
    [detailRowEstimatedHeight, view.renderRowMetrics, view.rows, view.rowHeight],
  );

  // Scroll anchoring (INV-24): when rows above the anchor change height (measured detail rows)
  // without a scroll, keep the anchor row at the same screen position. Rows are positioned from
  // the projected metrics, so the anchor's offset comes from the metrics — no layout read
  // (a `getBoundingClientRect` per scroll commit forced a synchronous layout every frame).
  const rowsStartOffset = view.rowsStartOffset ?? view.rowsStartIndex * view.rowHeight;
  useLayoutEffect(() => {
    const viewportElement = containerRef.current;
    if (!viewportElement) return;
    const offsetOf = (rowId: string): number | undefined => {
      const index = view.rows.findIndex((row) => row.rowId === rowId);
      return index === -1 ? undefined : rowsStartOffset + (rowMetrics.offsets[index] ?? 0);
    };

    const previous = anchorRef.current;
    if (
      previous &&
      previous.scrollTop === view.scrollTop &&
      previous.totalHeight !== rowMetrics.totalHeight
    ) {
      const offset = offsetOf(previous.rowId);
      const delta = offset === undefined ? 0 : offset - previous.offset;
      if (delta !== 0) {
        viewportElement.scrollTop += delta;
        api.setViewport({
          scrollTop: viewportElement.scrollTop,
          scrollLeft: viewportElement.scrollLeft,
        });
      }
    }

    const anchorRowId = getAnchorRowId(view.rows);
    const anchorOffset = anchorRowId !== undefined ? offsetOf(anchorRowId) : undefined;
    anchorRef.current =
      anchorRowId !== undefined && anchorOffset !== undefined
        ? {
            rowId: anchorRowId,
            offset: anchorOffset,
            scrollTop: view.scrollTop,
            totalHeight: rowMetrics.totalHeight,
          }
        : undefined;
  }, [api, rowMetrics, rowsStartOffset, view.rows, view.scrollTop]);

  const knownTotalHeight =
    view.scrollHeight ?? (view.totalCount !== undefined ? view.totalCount * view.rowHeight : 0);
  const innerHeight = Math.max(knownTotalHeight, rowsStartOffset + rowMetrics.totalHeight);
  const innerWidth = view.totalWidth;

  return (
    <div
      ref={containerRef}
      className="bmesh-viewport"
      role="rowgroup"
      tabIndex={0}
      onScroll={handleScroll}
      onKeyDown={interactions.onViewportKeyDown}
    >
      <div className="bmesh-viewport-spacer" style={{ height: innerHeight, width: innerWidth }}>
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
