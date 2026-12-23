import type { ReactNode, UIEvent } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type { GridSnapshot, RenderRow } from "@bmesh/core";
import { effectiveLayout } from "../columns/money-floor";
import { markViewportHost } from "../hooks/grid-options";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useSnapshotSelector } from "../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { gridSourceOf } from "../store/grid-source";
import type { BMeshSlots, DetailRendererContext } from "../types/bmesh-props";
import { BodyRows } from "./body/body-rows";
import { useScrollXController } from "./horizontal-window";

export interface ViewportProps<TRow = unknown> {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
  renderDetail?: ((context: DetailRendererContext<TRow>) => ReactNode) | undefined;
  detailRowMinHeight?: number | undefined;
  detailRowMaxHeight?: number | undefined;
  actionsDisplayMax?: number | undefined;
  requestConfirm?: BMeshSlots<TRow>["requestConfirm"] | undefined;
  renderGroupRow?: BMeshSlots<TRow>["renderGroupRow"] | undefined;
  renderChildRowsStatus?: BMeshSlots<TRow>["renderChildRowsStatus"] | undefined;
}

const getAnchorRowId = <TRow,>(rows: readonly RenderRow<TRow>[]): string | undefined => {
  for (const row of rows) {
    if (row.kind !== "detail" && row.kind !== "placeholder") return row.rowId;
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
  detailRowMinHeight,
  detailRowMaxHeight,
  actionsDisplayMax,
  requestConfirm,
  renderGroupRow,
  renderChildRowsStatus,
}: ViewportProps<TRow>) => {
  const api = useGridApiContext<TRow>();
  const source = gridSourceOf(api);
  // Sizes only: no scroll offset is ever part of a React slice (D-5, PF-COMMITS).
  const innerWidth = useSnapshotSelector(
    api,
    useCallback(
      (snapshot: GridSnapshot<TRow>) => effectiveLayout(api, snapshot).totalWidth, // money floor
      [api],
    ),
  );
  const structure = useSyncExternalStore(
    source.subscribeStructure,
    source.getStructure,
    source.getStructure,
  );
  const containerRef = useRef<HTMLDivElement>(null);
  /** The last scroll offsets this element reported (or was set to). */
  const domScroll = useRef({ top: 0, left: 0 });
  /** The browser cut the last correction off at the end of the list. */
  const isCut = useRef(false);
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

  // A layout effect: the first size is known before `useGridApi` starts the grid (its layout effect
  // runs after this one), so `deferUntilSized` can hold `initial` back for a 0 px viewport (E-5).
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const unmark = markViewportHost(api);

    const updateSize = () => {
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

  // First rows in the first possible frame. `useSyncExternalStore` subscribes in a passive effect,
  // which React runs after the first paint, so rows that are answered before it would wait for
  // another task and an empty frame. Until then this layout-effect subscription commits them.
  const [, commitFirstRows] = useReducer((n: number) => n + 1, 0);
  const stopFirstRows = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const stop = source.subscribeStructure(() => {
      if (source.getStructure().rows.length === 0) return;
      stopFirstRows.current?.();
      queueMicrotask(() => flushSync(commitFirstRows));
    });
    stopFirstRows.current = () => {
      stop();
      stopFirstRows.current = undefined;
    };
    return () => stopFirstRows.current?.();
  }, [source]);
  useEffect(() => stopFirstRows.current?.(), [source]);

  // Core → DOM for programmatic scrolls, outside React. User scrolls already match (the element
  // reported them), so the common path writes nothing and reads no layout.
  useEffect(() => {
    const sync = () => {
      const element = containerRef.current;
      if (!element) return;
      const { top } = source.getScroll();
      if (top !== domScroll.current.top) {
        domScroll.current = { ...domScroll.current, top };
        // By how much, not where to: Firefox drops a turn of the wheel that is on its way otherwise.
        element.scrollBy({ top: top - element.scrollTop, behavior: "instant" });
        // Rows came in above, and the list is not drawn at its new height yet.
        isCut.current = element.scrollTop < top - 1;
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

  // Scroll anchoring (INV-24): when rows above the anchor change height (measured detail rows)
  // without a scroll, keep the anchor row at the same screen position. Offsets come from the
  // projected metrics; the scroll offset from the channel — no layout read.
  const { rows, metrics: rowMetrics, startOffset: rowsStartOffset } = structure;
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

  const hasChevron = rows.some((row) => row.kind === "data" && row.tree !== undefined);
  const innerHeight = Math.max(structure.scrollHeight, rowsStartOffset + rowMetrics.totalHeight);
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!isCut.current || !element) return;
    isCut.current = false;
    element.scrollBy({ top: source.getScroll().top - element.scrollTop, behavior: "instant" });
  }, [source, innerHeight]);

  return (
    <div
      ref={containerRef}
      className="bmesh-viewport"
      role="rowgroup"
      tabIndex={-1}
      onScroll={handleScroll}
    >
      <div
        className="bmesh-viewport-spacer"
        data-bmesh-tree={hasChevron ? "" : undefined}
        style={{ height: innerHeight, width: innerWidth }}
      >
        <BodyRows<TRow>
          interactions={interactions}
          prefetchColumns={prefetchColumns}
          renderDetail={renderDetail}
          detailRowMinHeight={detailRowMinHeight}
          detailRowMaxHeight={detailRowMaxHeight}
          actionsDisplayMax={actionsDisplayMax}
          requestConfirm={requestConfirm}
          renderGroupRow={renderGroupRow}
          renderChildRowsStatus={renderChildRowsStatus}
        />
      </div>
    </div>
  );
};
