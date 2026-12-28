import type { ReactNode, RefObject, UIEvent } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type { GridSnapshot } from "@bmesh/core";
import { effectiveLayout } from "../columns/money-floor";
import { markViewportHost } from "../hooks/grid-options";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useSnapshotSelector } from "../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { gridSourceOf } from "../store/grid-source";
import type { BMeshSlots, DetailRendererContext } from "../types/bmesh-props";
import { BodyRows } from "./body/body-rows";
import { useScrollXController } from "./horizontal-window";

/** The grids that were told of, in development. */
const saidNoSize = /* @__PURE__ */ new WeakSet<object>();

/**
 * In development, after a second: says when nothing gives the grid a size, so that no row shows. Returns
 * what stops the wait.
 */
const warnOfNoSize = (
  api: object,
  containerRef: RefObject<HTMLDivElement | null>,
  hasRows: boolean,
): (() => void) | undefined => {
  // A dev server may put the value of `process.env.NODE_ENV` in place and define no `process`: asking
  // for `process` first would keep the warning from a browser. Without either, reading it throws.
  try {
    if (process.env.NODE_ENV !== "production") {
      const timer = setTimeout(() => {
        const element = containerRef.current;
        // A hidden grid (`display: none`, a closed dialog) has no box at all: that is no mistake. A
        // document without a width lays nothing out, as in a DOM for tests.
        if (element === null || element.getClientRects().length === 0 || saidNoSize.has(api))
          return;
        if (element.ownerDocument.documentElement.clientWidth === 0) return;
        if (element.clientWidth > 0 && (element.clientHeight > 0 || !hasRows)) return;
        saidNoSize.add(api);
        console.warn(
          "[bmesh] no-size: the grid has had no height or width for a second, so no row shows. Give it a height, e.g. <BMesh style={{ height: 400 }}>, or a parent that has one.",
        );
      }, 1000);
      return () => clearTimeout(timer);
    }
  } catch {
    // Neither a bundler nor Node: nothing to say.
  }
  return undefined;
};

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
  /** The last scroll offset this element reported (or was set to). */
  const domTop = useRef(0);
  /** The browser cut the last correction off at the end of the list. */
  const isCut = useRef(false);
  const scrollX = useScrollXController();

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

  // In development: a grid whose rows nobody can see, because nothing gives it a size.
  const hasRows = structure.rows.length > 0;
  useEffect(() => warnOfNoSize(api, containerRef, hasRows), [api, hasRows]);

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
      if (top !== domTop.current) {
        domTop.current = top;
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
    domTop.current = scrollTop;
    scrollX?.set(scrollLeft);
    api.setViewport({ scrollTop, scrollLeft });
  };

  const { rows, metrics: rowMetrics, startOffset: rowsStartOffset } = structure;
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
