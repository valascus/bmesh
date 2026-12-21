import type { ReactNode, UIEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { computeRenderRowMetrics, type GridSnapshot, type RenderRow } from "@bmesh/core";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { shallowEqual, useGridSelector } from "../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { useRowElementMap } from "../intent/row-element-map";
import type { BMeshSlots, DetailRendererContext } from "../types/bmesh-props";
import { SCROLL_X_VAR } from "./horizontal-window";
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

/** Mirror the main pane's horizontal offset into `--bmesh-scroll-x` on the grid root. */
const writeScrollX = (viewport: HTMLElement): void => {
  const root = viewport.closest<HTMLElement>("[data-bmesh-root]") ?? viewport;
  root.style.setProperty(SCROLL_X_VAR, `${viewport.scrollLeft}px`);
};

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
    writeScrollX(element);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [api]);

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
    writeScrollX(event.currentTarget);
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

  useLayoutEffect(() => {
    const viewportElement = containerRef.current;
    if (!viewportElement) return;

    const previous = anchorRef.current;
    if (previous && previous.scrollTop === view.scrollTop) {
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

    const anchorRowId = getAnchorRowId(view.rows);
    const anchorElement = anchorRowId ? rowMap.get(anchorRowId) : undefined;
    anchorRef.current =
      anchorRowId && anchorElement
        ? {
            rowId: anchorRowId,
            top: anchorElement.getBoundingClientRect().top,
            scrollTop: view.scrollTop,
            totalHeight: rowMetrics.totalHeight,
          }
        : undefined;
  }, [api, rowMap, rowMetrics.totalHeight, view.rows, view.scrollTop]);

  const knownTotalHeight =
    view.scrollHeight ?? (view.totalCount !== undefined ? view.totalCount * view.rowHeight : 0);
  const innerHeight = Math.max(
    knownTotalHeight,
    (view.rowsStartOffset ?? view.rowsStartIndex * view.rowHeight) + rowMetrics.totalHeight,
  );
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
