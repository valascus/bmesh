import { createContext, createElement, useCallback, useContext, useMemo, useRef } from "react";
import type { HTMLAttributes, ReactElement } from "react";
import type { ColumnLayoutState, GridApi, NormalizedColumn } from "@bmesh/core";
import { useGridSelector } from "../hooks/use-grid-selector";

export interface HorizontalWindow {
  firstIndex: number;
  lastIndex: number;
  offsets: Record<string, number>;
  totalWidth: number;
}

export interface ComputeHorizontalWindowInput {
  order: readonly string[];
  widths: Readonly<Record<string, number>>;
  scrollLeft: number;
  containerWidth: number;
  prefetchColumns: number;
}

export const computeHorizontalWindow = (input: ComputeHorizontalWindowInput): HorizontalWindow => {
  const { order, widths, scrollLeft, containerWidth, prefetchColumns } = input;
  const offsets: Record<string, number> = {};

  if (order.length === 0) {
    return { firstIndex: 0, lastIndex: -1, offsets, totalWidth: 0 };
  }

  const visibleStart = Math.max(0, scrollLeft);
  const visibleEnd = Math.max(visibleStart, visibleStart + Math.max(0, containerWidth));
  let running = 0;
  let firstVisible = -1;
  let lastVisible = -1;

  for (let i = 0; i < order.length; i += 1) {
    const id = order[i];
    if (id === undefined) continue;
    const width = Math.max(0, widths[id] ?? 0);
    offsets[id] = running;
    const columnStart = running;
    const columnEnd = running + width;
    if (firstVisible === -1 && columnEnd > visibleStart) {
      firstVisible = i;
    }
    if (columnStart < visibleEnd) {
      lastVisible = i;
    }
    running = columnEnd;
  }

  if (firstVisible === -1) firstVisible = order.length - 1;
  if (lastVisible === -1) lastVisible = firstVisible;

  return {
    firstIndex: Math.max(0, firstVisible - prefetchColumns),
    lastIndex: Math.min(order.length - 1, lastVisible + prefetchColumns),
    offsets,
    totalWidth: running,
  };
};

export interface HorizontalColumnWindow<TRow> {
  layout: ColumnLayoutState<TRow>;
  window: HorizontalWindow;
  /** The main-pane columns currently mounted (window slice of `layout.visibleMain`). */
  mainColumns: readonly NormalizedColumn<TRow>[];
}

/**
 * The mounted main-pane column window. Subscribes to the layout and to the window *indices* only,
 * so a horizontal scroll inside the same column window re-renders nothing (PF-HSCROLL). Returned
 * objects keep their identity until the layout or the indices change.
 */
export const useHorizontalColumnWindow = <TRow>(
  api: GridApi<TRow>,
  prefetchColumns: number,
): HorizontalColumnWindow<TRow> => {
  const selected = useGridSelector(
    api,
    (snapshot) => {
      const layout = snapshot.columnLayout;
      const window = computeHorizontalWindow({
        order: layout.visibleMain.map((column) => column.id),
        widths: layout.widths,
        scrollLeft: snapshot.viewport.scrollLeft,
        containerWidth: snapshot.viewport.containerWidth,
        prefetchColumns,
      });
      return { layout, firstIndex: window.firstIndex, lastIndex: window.lastIndex, window };
    },
    (a, b) => a.layout === b.layout && a.firstIndex === b.firstIndex && a.lastIndex === b.lastIndex,
  );
  return useMemo(
    () => ({
      layout: selected.layout,
      window: selected.window,
      mainColumns: selected.layout.visibleMain.slice(selected.firstIndex, selected.lastIndex + 1),
    }),
    [selected],
  );
};

/**
 * Horizontal scroll of the main-pane strips (header, rows, group rows, pinned rows), applied
 * imperatively: the viewport's scroll handler writes one `transform` per mounted strip, and a strip
 * that mounts mid-scroll picks up the current offset. No React render (PF-HSCROLL), and only the
 * strips' own styles are invalidated (a CSS variable on the grid root invalidated every node).
 */
export interface ScrollXController {
  /** Ref callback target: registers a strip and applies the current offset. */
  attach(element: HTMLElement): void;
  detach(element: HTMLElement): void;
  set(scrollLeft: number): void;
  get(): number;
}

const transformFor = (scrollLeft: number): string =>
  scrollLeft === 0 ? "" : `translateX(${-scrollLeft}px)`;

export const createScrollXController = (): ScrollXController => {
  let scrollLeft = 0;
  const strips = new Set<HTMLElement>();
  return {
    attach(element) {
      strips.add(element);
      element.style.transform = transformFor(scrollLeft);
    },
    detach(element) {
      strips.delete(element);
    },
    set(next) {
      if (next === scrollLeft) return;
      scrollLeft = next;
      const transform = transformFor(next);
      for (const element of strips) element.style.transform = transform;
    },
    get: () => scrollLeft,
  };
};

const ScrollXContext = createContext<ScrollXController | null>(null);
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

/** A `<div>` main-pane strip that follows the horizontal scroll (for rows rendered in loops). */
export const ScrollXStripDiv = (props: HTMLAttributes<HTMLDivElement>): ReactElement => {
  const ref = useScrollXStrip();
  return createElement("div", { ...props, ref });
};
