import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  deriveCellClasses,
  deriveCellStyle,
  type HBFSGridMessages,
  type CellFormatConfig,
  type FormatContext,
  type GridApi,
} from "@hbfs-grid/core";
import { createStyleComposer, type StyleComposer } from "./style-composer";

export interface UseCellFormatComposerInput<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  locale: string | undefined;
  messages: HBFSGridMessages | undefined;
  config: CellFormatConfig<TRow> | undefined;
}

/** Direction-aware flash on the public `.hbfs-grid-cell` box. Delegates to the composer's `flash`
 *  (T0.4), so the auto-clear timer is cancelled by the composer's `recycle()` when the pooled
 *  node is detached/reused — an index-keyed node never flashes for the wrong rowId. */
export type CellFlash = (direction: "up" | "down" | "neutral", durationMs: number) => void;

export interface CellFormatComposer {
  /** Ref callback that mounts/recycles the style composer on the public box. */
  ref: (element: HTMLElement | null) => void;
  /** Trigger a direction-aware flash; no-op when no composer is attached. */
  flash: CellFlash;
  /** Cancel a pending flash (e.g. an index-keyed node recycling to a new rowId); no-op when none. */
  clearFlash: () => void;
}

/**
 * Cell counterpart to {@link useRowFormatComposer}. The returned ref is stable (composer created
 * once per DOM node, recycled on detach/pool-reuse). A cell with format config re-derives on its
 * `subscribeRow` tick (rebound on rowId change) and on every commit; a cell with no config never
 * subscribes — keeping `DefaultTextCell` the sole per-cell value subscriber for plain cells and
 * preserving row-listener ordering — but still clears any formatting left over from prior config.
 */
export const useCellFormatComposer = <TRow>({
  api,
  rowId,
  columnId,
  locale,
  messages,
  config,
}: UseCellFormatComposerInput<TRow>): CellFormatComposer => {
  const composerRef = useRef<StyleComposer | undefined>(undefined);
  const inputs = useRef({ rowId, columnId, locale, messages, config });
  inputs.current = { rowId, columnId, locale, messages, config };

  const derive = useCallback((): void => {
    const composer = composerRef.current;
    if (composer === undefined) return;
    const current = inputs.current;
    if (current.config === undefined) {
      composer.apply({ classes: [], style: undefined });
      return;
    }
    const value = api.getCellValue(current.rowId, current.columnId);
    const row = api.getRow(current.rowId);
    const ctx: FormatContext = {
      locale: current.locale ?? "en-US",
      messages: current.messages ?? {},
      now: () => Date.now(),
    };
    const classes = row === undefined ? [] : deriveCellClasses(current.config, value, row, ctx);
    const style = row === undefined ? undefined : deriveCellStyle(current.config, value, row, ctx);
    composer.apply({ classes, style });
  }, [api]);

  const ref = useCallback((element: HTMLElement | null): void => {
    composerRef.current?.recycle();
    composerRef.current = element === null ? undefined : createStyleComposer(element);
  }, []);

  const flash = useCallback<CellFlash>((direction, durationMs) => {
    composerRef.current?.flash(direction, durationMs);
  }, []);

  const clearFlash = useCallback((): void => {
    composerRef.current?.clearFlash();
  }, []);

  const hasConfig = config !== undefined;
  useEffect(() => {
    if (!hasConfig) return;
    return api.subscribeRow(rowId, derive);
  }, [api, derive, rowId, hasConfig]);

  useLayoutEffect(() => {
    derive();
  });

  return { ref, flash, clearFlash };
};
