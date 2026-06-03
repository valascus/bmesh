import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { GridApi } from "@hbfs-grid/core";

type MeasuredRowHeightApi<TRow> = GridApi<TRow> & {
  setRenderRowHeight?: (rowId: string, height: number) => unknown;
};

export interface UseMeasuredRowHeightOptions<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  minHeight?: number | undefined;
  maxHeight?: number | undefined;
}

export interface MeasuredRowHeightHandle {
  ref: (element: HTMLElement | null) => void;
  report: (height: number) => void;
}

const clampHeight = (
  height: number,
  minHeight: number | undefined,
  maxHeight: number | undefined,
) => {
  const min = minHeight ?? 0;
  const max = Math.max(min, maxHeight ?? Number.POSITIVE_INFINITY);
  return Math.min(max, Math.max(min, height));
};

const measureElementHeight = (element: HTMLElement): number =>
  Math.max(element.getBoundingClientRect().height, element.scrollHeight);

export const useMeasuredRowHeight = <TRow>({
  api,
  rowId,
  minHeight,
  maxHeight,
}: UseMeasuredRowHeightOptions<TRow>): MeasuredRowHeightHandle => {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const lastReported = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    lastReported.current = undefined;
  }, [rowId]);

  const report = useCallback(
    (height: number) => {
      if (!Number.isFinite(height)) return;
      const clamped = clampHeight(height, minHeight, maxHeight);
      if (lastReported.current === clamped) return;
      lastReported.current = clamped;

      const setRenderRowHeight = (api as MeasuredRowHeightApi<TRow>).setRenderRowHeight;
      if (typeof setRenderRowHeight === "function") {
        setRenderRowHeight.call(api, rowId, clamped);
      }
    },
    [api, maxHeight, minHeight, rowId],
  );

  useLayoutEffect(() => {
    if (!element) return;

    report(measureElementHeight(element));
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => {
      report(measureElementHeight(element));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, report]);

  return { ref: setElement, report };
};
