import { useMemo } from "react";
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

/** CSS custom property holding the main pane's horizontal scroll offset (e.g. `"240px"`). */
export const SCROLL_X_VAR = "--bmesh-scroll-x";

/**
 * Transform for every main-pane inner strip (header, rows, group rows, pinned rows). The viewport
 * writes `--bmesh-scroll-x` on the grid root on scroll, so a horizontal scroll moves all strips with
 * one style write and no React render (PF-HSCROLL).
 */
export const SCROLL_X_TRANSFORM = `translateX(calc(var(${SCROLL_X_VAR}, 0px) * -1))`;
