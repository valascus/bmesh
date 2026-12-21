import type { ReactNode, UIEvent } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { computeRenderRowMetrics, type GridSnapshot, type RenderRow } from "@bmesh/core";
import { effectiveLayout } from "../columns/money-floor";
import { markViewportHost } from "../hooks/grid-options";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { shallowEqual, useSnapshotSelector } from "../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { gridSourceOf } from "../store/grid-source";
import type { BMeshSlots, DetailRendererContext } from "../types/bmesh-props";
import { Bands } from "./body/bands";
import { BodyRows } from "./body/body-rows";
import { useScrollXController, useScrollXPane } from "./horizontal-window";

/** Sizes only: no scroll offset is ever part of a React slice (D-5, PF-COMMITS). */
const selectViewportSlice = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  rowHeight: snapshot.viewport.rowHeight,
  renderRowMetrics: snapshot.renderRowMetrics,
  totalCount: snapshot.totalCount,
  scrollHeight: snapshot.scrollHeight,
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

/**
 * The Body viewport. Scroll goes DOM → `api.setViewport` → core (rAF) → structure; React commits
 * only when the row-id window changes (D-5). Programmatic scrolls (core moved `scrollTop`) reach
 * the element through the scroll channel, compared with the last offset this element reported —
 * never with a layout read.
 */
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
  const source = gridSourceOf(api);
  const selectSlice = useCallback(
    (snapshot: GridSnapshot<TRow>) => ({
      ...selectViewportSlice(snapshot),
      totalWidth: effectiveLayout(api, snapshot).totalWidth, // money floor (P2 stream d)
    }),
    [api],
  );
  const view = useSnapshotSelector(api, selectSlice, shallowEqual);
  const structure = useSyncExternalStore(
    source.subscribeStructure,
    source.getStructure,
    source.getStructure,
  );
  const containerRef = useRef<HTMLDivElement>(null);
  /** The last scroll offsets this element reported (or was set to). */
  const domScroll = useRef({ top: 0, left: 0 });
  const scrollX = useScrollXController();
  const spacerRef = useScrollXPane();
  /**
   * The rows layer is sticky at the inline start of the scroller and as wide as its client box, so
   * the native horizontal scroll does not move the rows: only the one `--bmesh-scroll-x` write on
   * the pane container does (D-5, D-P2-1). Without it rows moved twice (native + transform).
   */
  const layerRef = useRef<HTMLDivElement>(null);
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

  // A layout effect: the first size is known before `useGridApi` starts the grid (its layout effect
  // runs after this one), so `deferUntilSized` can hold `initial` back for a 0 px viewport (E-5).
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const unmark = markViewportHost(api);

    const updateSize = () => {
      const layer = layerRef.current;
      if (layer) layer.style.inlineSize = `${element.clientWidth}px`;
      api.setViewport({
        containerHeight: element.clientHeight,
        containerWidth: element.clientWidth,
      });
    };

    updateSize();
    scrollX?.set(element.scrollLeft);
    if (typeof ResizeObserver === "undefined") return unmark;
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => {
      observer.disconnect();
      unmark();
    };
  }, [api, scrollX]);

  // Core → DOM for programmatic scrolls, outside React. User scrolls already match (the element
  // reported them), so the common path writes nothing and reads no layout.
  useEffect(() => {
    const sync = () => {
      const element = containerRef.current;
      if (!element) return;
      const { top } = source.getScroll();
      if (top !== domScroll.current.top) {
        domScroll.current = { ...domScroll.current, top };
        element.scrollTop = top;
      }
    };
    sync();
    return source.subscribeScroll(sync);
  }, [source]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const scrollTop = event.currentTarget.scrollTop;
    const scrollLeft = event.currentTarget.scrollLeft;
    domScroll.current = { top: scrollTop, left: scrollLeft };
    scrollX?.set(scrollLeft);
    api.setViewport({ scrollTop, scrollLeft });
  };

  const rows = structure.rows;
  const rowMetrics = useMemo(
    () =>
      view.renderRowMetrics ??
      computeRenderRowMetrics(rows, (row: RenderRow<TRow>) =>
        row.kind === "detail" ? detailRowEstimatedHeight : view.rowHeight,
      ),
    [detailRowEstimatedHeight, view.renderRowMetrics, rows, view.rowHeight],
  );

  // Scroll anchoring (INV-24): when rows above the anchor change height (measured detail rows)
  // without a scroll, keep the anchor row at the same screen position. Offsets come from the
  // projected metrics; the scroll offset from the channel — no layout read.
  const rowsStartOffset = structure.startOffset;
  useLayoutEffect(() => {
    const viewportElement = containerRef.current;
    if (!viewportElement) return;
    const scrollTop = source.getScroll().top;
    const offsetOf = (rowId: string): number | undefined => {
      const index = rows.findIndex((row) => row.rowId === rowId);
      return index === -1 ? undefined : rowsStartOffset + (rowMetrics.offsets[index] ?? 0);
    };

    const previous = anchorRef.current;
    if (
      previous &&
      previous.scrollTop === scrollTop &&
      previous.totalHeight !== rowMetrics.totalHeight
    ) {
      const offset = offsetOf(previous.rowId);
      const delta = offset === undefined ? 0 : offset - previous.offset;
      if (delta !== 0) {
        const next = scrollTop + delta;
        viewportElement.scrollTop = next;
        domScroll.current = { ...domScroll.current, top: next };
        api.setViewport({ scrollTop: next, scrollLeft: domScroll.current.left });
      }
    }

    const anchorRowId = getAnchorRowId(rows);
    const anchorOffset = anchorRowId !== undefined ? offsetOf(anchorRowId) : undefined;
    anchorRef.current =
      anchorRowId !== undefined && anchorOffset !== undefined
        ? {
            rowId: anchorRowId,
            offset: anchorOffset,
            scrollTop: source.getScroll().top,
            totalHeight: rowMetrics.totalHeight,
          }
        : undefined;
  }, [api, source, rowMetrics, rowsStartOffset, rows]);

  const knownTotalHeight =
    view.scrollHeight ?? (view.totalCount !== undefined ? view.totalCount * view.rowHeight : 0);
  const innerHeight = Math.max(knownTotalHeight, rowsStartOffset + rowMetrics.totalHeight);
  const innerWidth = view.totalWidth;

  return (
    <div
      ref={containerRef}
      className="bmesh-viewport"
      role="rowgroup"
      tabIndex={-1}
      onScroll={handleScroll}
    >
      <Bands />
      <div
        ref={spacerRef}
        className="bmesh-viewport-spacer"
        style={{ height: innerHeight, width: innerWidth }}
      >
        <div ref={layerRef} className="bmesh-rows-layer">
          <BodyRows<TRow>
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
    </div>
  );
};
