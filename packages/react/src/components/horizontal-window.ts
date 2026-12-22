import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useDeferredValue,
  useMemo,
  useRef,
} from "react";
import type { HTMLAttributes, ReactElement } from "react";
import type { ColumnLayoutState, GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import { effectiveLayout } from "../columns/money-floor";
import { useSnapshotSelector } from "../hooks/use-grid-selector";

export interface HorizontalWindow {
  firstIndex: number;
  lastIndex: number;
  offsets: Readonly<Record<string, number>>;
  totalWidth: number;
}

export interface ComputeHorizontalWindowInput {
  order: readonly string[];
  widths: Readonly<Record<string, number>>;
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
  const prefix = buildColumnPrefix(input.order, input.widths);
  if (input.order.length === 0) {
    return { firstIndex: 0, lastIndex: -1, offsets: prefix.offsets, totalWidth: 0 };
  }
  // RTL scroll offsets are negative in the browser; the window is measured from inline start.
  const [first, last] = visibleColumnRange(
    prefix,
    Math.abs(input.scrollLeft),
    input.containerWidth,
  );
  return {
    firstIndex: Math.max(0, first - input.prefetchColumns),
    lastIndex: Math.min(input.order.length - 1, last + input.prefetchColumns),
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
  firstIndex: number;
  lastIndex: number;
  /** Every main column is mounted (within the cell budget): no hysteresis window. */
  all: boolean;
}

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
      if (n <= columnBudgetFor(containerHeight, rowHeight)) {
        if (prev !== undefined && prev.layout === layout && prev.all) return prev;
        const all = { layout, firstIndex: 0, lastIndex: n - 1, all: true };
        previous.current = all;
        return all;
      }
      // RTL scroll offsets are negative in the browser; the window is measured from inline start.
      const [first, last] = visibleColumnRange(prefix, Math.abs(scrollLeft), containerWidth);
      if (
        prev !== undefined &&
        prev.layout === layout &&
        !prev.all &&
        (n === 0 || (first >= prev.firstIndex && last <= prev.lastIndex))
      ) {
        return prev;
      }
      const next = {
        layout,
        firstIndex: n === 0 ? 0 : Math.max(0, first - prefetchColumns),
        lastIndex: n === 0 ? -1 : Math.min(n - 1, last + prefetchColumns),
        all: false,
      };
      previous.current = next;
      return next;
    },
    [api, prefetchColumns],
  );
  const selected = useSnapshotSelector(
    api,
    selector,
    (a, b) => a.layout === b.layout && a.firstIndex === b.firstIndex && a.lastIndex === b.lastIndex,
  );
  // The window indices as ONE number, so an unchanged window is `Object.is`-equal and a layout
  // change alone (a resize with every column mounted) schedules no deferred re-render.
  const key = selected.firstIndex * WINDOW_KEY_RADIX + (selected.lastIndex + 1);
  const deferredKey = useDeferredValue(key);
  const n = selected.layout.visibleMain.length;
  let firstIndex = Math.floor(deferredKey / WINDOW_KEY_RADIX);
  let lastIndex = (deferredKey % WINDOW_KEY_RADIX) - 1;
  if (lastIndex > n - 1 || firstIndex > Math.max(0, n - 1)) {
    // The deferred window does not fit the new layout (columns removed): use the urgent one.
    firstIndex = selected.firstIndex;
    lastIndex = selected.lastIndex;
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

const WINDOW_KEY_RADIX = 1 << 16;

/** The CSS variable the body pane container carries; row strips translate by it (D-5). */
export const SCROLL_X_VAR = "--bmesh-scroll-x";

/**
 * Horizontal scroll, applied imperatively with no React render (PF-HSCROLL). Pane containers (the
 * body rows' container) get ONE CSS-variable write per frame that every row strip inside reads
 * (decision D-P2-1: one write per pane container, not per row strip). Stand-alone strips (header,
 * pinned-row panels, group rows) still take a transform each; there are a handful of them.
 */
export interface ScrollXController {
  /** Ref callback target: registers a strip and applies the current offset. */
  attach(element: HTMLElement): void;
  detach(element: HTMLElement): void;
  /** Registers a pane container: it gets the `--bmesh-scroll-x` variable. */
  attachPane(element: HTMLElement): void;
  detachPane(element: HTMLElement): void;
  set(scrollLeft: number): void;
  get(): number;
  /** Called synchronously on every offset change (before the frame paints). */
  subscribe(listener: (scrollLeft: number) => void): () => void;
}

const transformFor = (scrollLeft: number): string =>
  scrollLeft === 0 ? "" : `translateX(${-scrollLeft}px)`;

/**
 * True when structural CSS moves the strip with the Body scroller (a scroll-driven animation): the
 * compositor does it in the same frame as the Body, and no script writes a transform. Browsers
 * without scroll timelines, and apps that switch the animation off, get the transform write.
 */
const isScrollDriven = (element: HTMLElement): boolean =>
  getComputedStyle(element).animationName?.startsWith("bmesh-scroll-x");

export const createScrollXController = (): ScrollXController => {
  let scrollLeft = 0;
  const strips = new Set<HTMLElement>();
  /** Read once, at the first scroll after a strip appeared. */
  let driven: boolean | undefined;
  const panes = new Set<HTMLElement>();
  const listeners = new Set<(scrollLeft: number) => void>();
  const writePane = (element: HTMLElement): void => {
    element.style.setProperty(SCROLL_X_VAR, `${-scrollLeft}px`);
  };
  return {
    attach(element) {
      driven = undefined;
      strips.add(element);
      element.style.transform = transformFor(scrollLeft);
    },
    detach(element) {
      strips.delete(element);
    },
    attachPane(element) {
      panes.add(element);
      writePane(element);
    },
    detachPane(element) {
      panes.delete(element);
    },
    set(next) {
      if (next === scrollLeft) return;
      scrollLeft = next;
      const transform = transformFor(next);
      for (const element of strips) {
        if (driven === undefined) driven = isScrollDriven(element);
        if (!driven) element.style.transform = transform;
      }
      for (const element of panes) writePane(element);
      for (const listener of listeners) listener(next);
    },
    get: () => scrollLeft,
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

/** Stable ref callback that keeps a main-pane strip aligned with the horizontal scroll. */
export const useScrollXStrip = (): ((element: HTMLElement | null) => void) => {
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

/** Stable ref callback for a pane container (one `--bmesh-scroll-x` write per frame). */
export const useScrollXPane = (): ((element: HTMLElement | null) => void) => {
  const controller = useContext(ScrollXContext);
  const current = useRef<HTMLElement | null>(null);
  return useCallback(
    (element: HTMLElement | null) => {
      if (current.current && controller) controller.detachPane(current.current);
      current.current = element;
      if (element && controller) controller.attachPane(element);
    },
    [controller],
  );
};

/** A `<div>` main-pane strip that follows the horizontal scroll (for rows rendered in loops). */
export const ScrollXStripDiv = (props: HTMLAttributes<HTMLDivElement>): ReactElement => {
  const ref = useScrollXStrip();
  return createElement("div", { ...props, ref });
};
