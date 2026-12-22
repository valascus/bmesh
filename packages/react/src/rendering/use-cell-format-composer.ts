import { useEffect, useLayoutEffect, useRef } from "react";
import {
  deriveCellClasses,
  deriveCellStyle,
  type BMeshMessages,
  type CellFormatConfig,
  type FormatContext,
  type GridApi,
} from "@bmesh/core";
import { createStyleComposer, type StyleComposer } from "./style-composer";

export interface UseCellFormatComposerInput<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  locale: string | undefined;
  messages: BMeshMessages | undefined;
  config: CellFormatConfig<TRow> | undefined;
  /** The row object the cell rendered with; a new identity re-derives (row replaced in place). */
  row?: unknown;
  /** Called on each patch of the row, after the format rules: re-renders the cell's content. */
  tick?: (() => void) | undefined;
}

/** Default flash duration; mirrors the `--bmesh-cell-flash-duration` theme token (Phase 13). */
export const FLASH_DURATION_MS = 600;

/** Direction-aware flash on the public `.bmesh-cell` box. Delegates to the composer's `flash`
 *  (T0.4), so the auto-clear timer is cancelled by the composer's `recycle()` when the pooled
 *  node is detached/reused — an index-keyed node never flashes for the wrong rowId. */
export type CellFlash = (direction: "up" | "down" | "neutral", durationMs: number) => void;

export interface CellFormatComposer {
  /** Ref callback that mounts/recycles the style composer on the public box. */
  ref: (element: HTMLElement | null) => void;
  /** Trigger a direction-aware flash; no-op when no element is attached. */
  flash: CellFlash;
  /** Cancel a pending flash (e.g. an index-keyed node recycling to a new rowId); no-op when none. */
  clearFlash: () => void;
}

interface CellComposerInputs<TRow> {
  rowId: string;
  columnId: string;
  locale: string | undefined;
  messages: BMeshMessages | undefined;
  config: CellFormatConfig<TRow> | undefined;
  tick: (() => void) | undefined;
}

/**
 * One stable object per cell: the ref/flash/clearFlash callbacks are created once, and the
 * imperative style composer is created lazily — only when the cell has format config or a flash
 * fires. A plain cell (the common case) never allocates a composer.
 */
class CellComposerController<TRow> implements CellFormatComposer {
  private element: HTMLElement | null = null;
  private composer: StyleComposer | undefined = undefined;
  inputs: CellComposerInputs<TRow>;

  api: GridApi<TRow>;

  constructor(api: GridApi<TRow>, inputs: CellComposerInputs<TRow>) {
    this.api = api;
    this.inputs = inputs;
  }

  private ensureComposer(): StyleComposer | undefined {
    if (this.composer === undefined && this.element !== null) {
      this.composer = createStyleComposer(this.element);
    }
    return this.composer;
  }

  readonly ref = (element: HTMLElement | null): void => {
    this.composer?.recycle();
    this.composer = undefined;
    this.element = element;
  };

  readonly flash: CellFlash = (direction, durationMs) => {
    this.ensureComposer()?.flash(direction, durationMs);
  };

  readonly clearFlash = (): void => {
    this.composer?.clearFlash();
  };

  readonly derive = (): void => {
    const current = this.inputs;
    if (current.config === undefined) {
      // Clear formatting left over from a prior config; nothing to do when none was ever owned.
      this.composer?.apply({ classes: [], style: undefined });
      return;
    }
    const composer = this.ensureComposer();
    if (composer === undefined) return;
    const value = this.api.getCellValue(current.rowId, current.columnId);
    const row = this.api.getRow(current.rowId);
    const ctx: FormatContext = {
      locale: current.locale ?? "en-US",
      messages: current.messages ?? {},
      now: () => Date.now(),
    };
    const classes = row === undefined ? [] : deriveCellClasses(current.config, value, row, ctx);
    const style = row === undefined ? undefined : deriveCellStyle(current.config, value, row, ctx);
    composer.apply({ classes, style });
  };

  /** A change flashes once: a refetch that repaints the row later is not that live change again. */
  private flashed: unknown;

  /** The cell's one row-patch subscription: format rules, then content, then the flash. */
  readonly subscribe = (): (() => void) => {
    this.flashed = undefined;
    const { rowId } = this.inputs;
    const unsubscribe = this.api.subscribeRow(rowId, () => {
      this.derive();
      const { columnId, tick } = this.inputs;
      if (tick === undefined) return;
      tick();
      const change = this.api.getLastChange(rowId, columnId);
      if (change !== undefined && change !== this.flashed) {
        this.flash(change.direction, FLASH_DURATION_MS);
      }
      this.flashed = change;
    });
    return () => {
      unsubscribe();
      this.clearFlash();
    };
  };
}

/**
 * Cell counterpart to {@link useRowFormatComposer}. The returned callbacks are stable (one
 * controller per cell); the style composer is created lazily on the attached node (only for
 * format config or a flash) and recycled on detach/pool-reuse. A cell with format config
 * re-derives on its `subscribeRow` tick (rebound on rowId change) and whenever a derivation input
 * changes; a cell with no config never subscribes — keeping `DefaultTextCell` the sole per-cell
 * value subscriber for plain cells and preserving row-listener ordering — but still clears any
 * formatting left over from prior config.
 */
export const useCellFormatComposer = <TRow>({
  api,
  rowId,
  columnId,
  locale,
  messages,
  config,
  row,
  tick,
}: UseCellFormatComposerInput<TRow>): CellFormatComposer => {
  const controllerRef = useRef<CellComposerController<TRow> | null>(null);
  let controller = controllerRef.current;
  if (controller === null) {
    controller = new CellComposerController(api, {
      rowId,
      columnId,
      locale,
      messages,
      config,
      tick,
    });
    controllerRef.current = controller;
  } else {
    controller.api = api;
    controller.inputs = { rowId, columnId, locale, messages, config, tick };
  }

  const live = config !== undefined || tick !== undefined;
  const { derive, subscribe } = controller;
  useEffect(() => (live ? subscribe() : undefined), [api, subscribe, rowId, columnId, live]);

  useLayoutEffect(derive, [derive, api, rowId, columnId, locale, messages, config, row]);

  return controller;
};
