import type { UIEvent } from "react";
import { createContext, useCallback, useContext, useDeferredValue, useMemo, useRef } from "react";
import type { ColumnLayoutState, GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { activeElementOf } from "@bmesh/core/internal";
import { effectiveLayout } from "../columns/money-floor";
import { useSnapshotSelector } from "../hooks/use-grid-selector";

export interface HorizontalWindow {
  firstIndex: number;
  lastIndex: number;
  offsets: Readonly<Record<string, number>>;
  totalWidth: number;
}

export interface ComputeHorizontalWindowInput {
  prefix: ColumnPrefix;
  scrollLeft: number;
  containerWidth: number;
  prefetchColumns: number;
}

/** Column prefix sums: `prefix[i]` is the start offset of column `i`, `prefix[n]` the total. */
export interface ColumnPrefix {
  readonly ids: readonly string[];
  readonly prefix: Float64Array;
  readonly offsets: Readonly<Record<string, number>>;
  readonly totalWidth: number;
}

export const buildColumnPrefix = (
  order: readonly string[],
  widths: Readonly<Record<string, number>>,
): ColumnPrefix => {
  const prefix = new Float64Array(order.length + 1);
  const offsets: Record<string, number> = {};
  let running = 0;
  for (let i = 0; i < order.length; i += 1) {
    const id = order[i] as string;
    offsets[id] = running;
    prefix[i] = running;
    running += Math.max(0, widths[id] ?? 0);
  }
  prefix[order.length] = running;
  return { ids: order, prefix, offsets, totalWidth: running };
};

const prefixByLayout = new WeakMap<object, ColumnPrefix>();

/** Main-pane prefix sums, cached per column layout object (rebuilt only on a layout change). */
export const mainPrefixOf = <TRow>(layout: ColumnLayoutState<TRow>): ColumnPrefix => {
  let cached = prefixByLayout.get(layout);
  if (cached === undefined) {
    cached = buildColumnPrefix(
      layout.visibleMain.map((column) => column.id),
      layout.widths,
    );
    prefixByLayout.set(layout, cached);
  }
  return cached;
};

/** Visible (unprefetched) column index range for a scroll offset: binary search on the prefix. */
export const visibleColumnRange = (
  prefix: ColumnPrefix,
  scrollLeft: number,
  containerWidth: number,
): readonly [number, number] => {
  const n = prefix.ids.length;
  if (n === 0) return [0, -1];
  const start = Math.max(0, scrollLeft);
  const end = Math.max(start, start + Math.max(0, containerWidth));
  // First column whose end > start.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((prefix.prefix[mid + 1] as number) > start) hi = mid;
    else lo = mid + 1;
  }
  const first = lo;
  // Last column whose start < end.
  lo = first;
  hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((prefix.prefix[mid] as number) < end) lo = mid;
    else hi = mid - 1;
  }
  return [first, Math.max(first, lo)];
};

export const computeHorizontalWindow = (input: ComputeHorizontalWindowInput): HorizontalWindow => {
  const { prefix } = input;
  // RTL scroll offsets are negative in the browser; the window is measured from inline start.
  const [first, last] = visibleColumnRange(
    prefix,
    Math.abs(input.scrollLeft),
    input.containerWidth,
  );
  return {
    firstIndex: Math.max(0, first - input.prefetchColumns),
    lastIndex: Math.min(prefix.ids.length - 1, last + input.prefetchColumns),
    offsets: prefix.offsets,
    totalWidth: prefix.totalWidth,
  };
};

export interface HorizontalColumnWindow<TRow> {
  layout: ColumnLayoutState<TRow>;
  window: HorizontalWindow;
  /** The main-pane columns currently mounted (window slice of `layout.visibleMain`). */
  mainColumns: readonly NormalizedColumn<TRow>[];
}

interface WindowSlice<TRow> {
  layout: ColumnLayoutState<TRow>;
  /** The window indices as ONE number, so an unchanged window is `Object.is`-equal. */
  key: number;
  /** Every main column is mounted (within the cell budget): no hysteresis window. */
  all: boolean;
}

const WINDOW_KEY_RADIX = 1 << 16;
const windowKeyOf = (first: number, last: number): number => first * WINDOW_KEY_RADIX + last + 1;
const indicesOf = (key: number): [first: number, last: number] => [
  Math.floor(key / WINDOW_KEY_RADIX),
  (key % WINDOW_KEY_RADIX) - 1,
];

/** Cell budget of the adaptive column window (amended D-5): mounted rows x mounted columns. */
export const COLUMN_CELL_BUDGET = 1_400;
/** Rows kept mounted beyond the visible ones at rest (the budget's row count). */
const REST_OVERSCAN_ROWS = 10;

/**
 * Columns the adaptive window mounts for a viewport: `floor(budget / mounted rows)`. A grid whose
 * main pane has at most this many columns mounts them all and never changes its column window
 * while scrolling horizontally (amended D-5). The row count is the at-rest count (visible + 10),
 * so the budget does not flip while a vertical scroll briefly mounts more rows.
 */
export const columnBudgetFor = (containerHeight: number, rowHeight: number): number => {
  const visibleRows = rowHeight > 0 ? Math.ceil(Math.max(0, containerHeight) / rowHeight) : 0;
  return Math.floor(COLUMN_CELL_BUDGET / Math.max(1, visibleRows + REST_OVERSCAN_ROWS));
};

/**
 * The mounted main-pane column window. Adaptive (amended D-5): every main column is mounted while
 * the count fits the cell budget; wider grids virtualise with hysteresis (the window moves only
 * when a visible column falls outside the mounted, prefetched window). The prefix sums are cached
 * per layout. A window move with an unchanged layout is a NON-URGENT commit (`useDeferredValue`);
 * a layout change (resize, reorder, pin) applies at once.
 */
export const useHorizontalColumnWindow = <TRow>(
  api: GridApi<TRow>,
  prefetchColumns: number,
): HorizontalColumnWindow<TRow> => {
  const previous = useRef<WindowSlice<TRow> | undefined>(undefined);
  const selector = useCallback(
    (snapshot: GridSnapshot<TRow>): WindowSlice<TRow> => {
      const layout = effectiveLayout(api, snapshot); // money floor (P2 stream d)
      const prefix = mainPrefixOf(layout);
      const n = prefix.ids.length;
      const prev = previous.current;
      const { containerHeight, containerWidth, rowHeight, scrollLeft } = snapshot.viewport;
      const all = n <= columnBudgetFor(containerHeight, rowHeight);
      let first = 0;
      let last = n - 1;
      if (!all) {
        // RTL scroll offsets are negative in the browser; the window is measured from inline start.
        [first, last] = visibleColumnRange(prefix, Math.abs(scrollLeft), containerWidth);
        if (prev !== undefined && prev.layout === layout && !prev.all) {
          const [from, to] = indicesOf(prev.key);
          if (first >= from && last <= to) return prev;
        }
        first = Math.max(0, first - prefetchColumns);
        last = Math.min(n - 1, last + prefetchColumns);
      }
      return (previous.current = { layout, key: windowKeyOf(first, last), all });
    },
    [api, prefetchColumns],
  );
  const selected = useSnapshotSelector(
    api,
    selector,
    (a, b) => a.layout === b.layout && a.key === b.key,
  );
  // A layout change alone (a resize with every column mounted) schedules no deferred re-render.
  const deferredKey = useDeferredValue(selected.key);
  const n = selected.layout.visibleMain.length;
  let [firstIndex, lastIndex] = indicesOf(deferredKey);
  if (lastIndex > n - 1 || firstIndex > Math.max(0, n - 1)) {
    // The deferred window does not fit the new layout (columns removed): use the urgent one.
    [firstIndex, lastIndex] = indicesOf(selected.key);
  }
  const { layout } = selected;
  return useMemo(() => {
    const prefix = mainPrefixOf(layout);
    return {
      layout,
      window: { firstIndex, lastIndex, offsets: prefix.offsets, totalWidth: prefix.totalWidth },
      mainColumns: layout.visibleMain.slice(firstIndex, lastIndex + 1),
    };
  }, [layout, firstIndex, lastIndex]);
};

/** The CSS variable a pane container outside the Body scroller carries; its strips move by it. */
export const SCROLL_X_VAR = "--bmesh-scroll-x";

/**
 * Horizontal scroll of what sits outside the Body scroller (header, pinned-row panels), applied
 * with no React render (PF-HSCROLL): at most ONE CSS-variable write per frame and pane container.
 */
export interface ScrollXController {
  /** Ref callback target: registers a pane container and applies the current offset. */
  attach(element: HTMLElement): void;
  detach(element: HTMLElement): void;
  set(scrollLeft: number): void;
  /**
   * Visible-first header: until the first fill it leaves out the columns that start beyond the
   * window's edge. The body calls `widen` with its own fill, so both arrive in one commit.
   */
  isWide(): boolean;
  widen(): void;
  onWiden(listener: () => void): void;
  /** Called synchronously on every offset change (before the frame paints). */
  subscribe(listener: (scrollLeft: number) => void): () => void;
}

export const createScrollXController = (): ScrollXController => {
  let scrollLeft = 0;
  let wide = false;
  let widened: (() => void) | undefined;
  /**
   * Value: structural CSS moves the pane with the Body scroller (a scroll-driven animation), so the
   * compositor moves both in one frame and no script writes. Turned on and read at the first scroll
   * (a mount does not pay for the animation). False
   * in browsers without scroll timelines and in apps that switch the animation off.
   */
  const panes = new Map<HTMLElement, boolean | undefined>();
  const listeners = new Set<(scrollLeft: number) => void>();
  const write = (element: HTMLElement): void => {
    element.style.setProperty(SCROLL_X_VAR, `${-scrollLeft}px`);
  };
  return {
    attach(element) {
      panes.set(element, undefined);
      write(element);
    },
    detach(element) {
      panes.delete(element);
    },
    set(next) {
      if (next === scrollLeft) return;
      scrollLeft = next;
      for (const [element, known] of panes) {
        let driven = known;
        if (driven === undefined) {
          element.setAttribute("data-bmesh-scrolled", "");
          // The header moves itself; in the totals and the pinned rows the strips move.
          const moving = element.querySelector(".bmesh-row-strip") ?? element;
          driven = getComputedStyle(moving).animationName?.startsWith("bmesh") ?? false;
          panes.set(element, driven);
        }
        if (!driven) write(element);
      }
      for (const listener of listeners) listener(next);
    },
    isWide: () => wide,
    widen() {
      wide = true;
      widened?.();
    },
    onWiden(listener) {
      widened = listener;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

const ScrollXContext = /*#__PURE__*/ createContext<ScrollXController | null>(null);
export const ScrollXProvider = ScrollXContext.Provider;
export const useScrollXController = (): ScrollXController | null => useContext(ScrollXContext);

/** Stable ref callback for a pane container that follows the horizontal scroll. */
export const useScrollXPane = (): ((element: HTMLElement | null) => void) => {
  const controller = useContext(ScrollXContext);
  const current = useRef<HTMLElement | null>(null);
  return useCallback(
    (element: HTMLElement | null) => {
      if (current.current && controller) controller.detach(current.current);
      current.current = element;
      if (element && controller) controller.attach(element);
    },
    [controller],
  );
};

/**
 * Scrolls the list to a header: all of it shows where there is room, else its start. The header does not scroll,
 * it goes with the list. A browser that brings a header into view knows nothing of that: it scrolls the box that
 * clips the row, so that names stand over other columns, and to the left it cannot do even that.
 */
export const showHeader = (element: Element | null): void => {
  const cell = element?.closest<HTMLElement>('[role="columnheader"]');
  const clip = cell?.closest<HTMLElement>(".bmesh-header-main");
  const scroller = clip?.closest(".bmesh")?.querySelector<HTMLElement>(".bmesh-viewport");
  if (!cell || !clip || !scroller) return;
  clip.scrollLeft = 0;
  // By its place, and not by what is on screen: the list may have moved since the last frame.
  const start = Number.parseFloat(cell.style.insetInlineStart);
  const left = Math.max(
    Math.min(Math.abs(scroller.scrollLeft), start),
    Math.min(start, start + cell.offsetWidth - clip.clientWidth),
  );
  // Right to left a scroll counts down from 0.
  scroller.scrollLeft = getComputedStyle(scroller).direction === "rtl" ? -left : left;
};

/** `onScroll` of the box that clips a header row: a header got the focus by other means than a key of the grid. */
export const onHeaderScroll = ({ currentTarget }: UIEvent<HTMLElement>): void => {
  if (currentTarget.scrollLeft) showHeader(activeElementOf(currentTarget));
};
