import { useEffect, useLayoutEffect, useState } from "react";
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
  /**
   * The row object the cell rendered with; a new identity re-derives (row replaced in place), and one
   * that is no longer the row when the cell starts to listen is a patch that it missed.
   */
  row?: unknown;
  /** Which element the cell renders: another one starts without the classes of its format rules. */
  shape?: unknown;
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
  private api!: GridApi<TRow>;
  private inputs!: CellComposerInputs<TRow>;

  /**
   * Takes over what the cell committed with, then derives. Called from a layout effect, never in
   * render: a row patch must not derive from a render that React discarded.
   */
  commit(api: GridApi<TRow>, inputs: CellComposerInputs<TRow>, row: unknown): void {
    this.api = api;
    this.inputs = inputs;
    if (row !== undefined) this.shown = row;
    this.derive();
  }

  private ensureComposer(): StyleComposer | undefined {
    if (this.composer === undefined && this.element !== null) {
      this.composer = createStyleComposer(this.element);
    }
    return this.composer;
  }

  readonly ref = (element: HTMLElement | null): void => {
    // StrictMode and a hidden tree take the element away and give the same one back: its classes
    // stay. The effect that writes them may not run again.
    if (element === null) this.clearFlash();
    if (element === null || element === this.element) return;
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

  private derive(): void {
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
    this.shown = row;
    const ctx: FormatContext = {
      locale: current.locale ?? "en-US",
      messages: current.messages ?? {},
      now: () => Date.now(),
    };
    const classes = row === undefined ? [] : deriveCellClasses(current.config, value, row, ctx);
    const style = row === undefined ? undefined : deriveCellStyle(current.config, value, row, ctx);
    composer.apply({ classes, style });
  }

  /** A change flashes once: a refetch that repaints the row later is not that live change again. */
  private flashed: unknown;

  /** The row as rendered or derived last. */
  private shown: unknown;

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
    // This runs after the paint: a patch may have come since the cell read its row.
    if (this.api.getRow(rowId) !== this.shown) {
      this.derive();
      this.inputs.tick?.();
    }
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
  shape,
  tick,
}: UseCellFormatComposerInput<TRow>): CellFormatComposer => {
  // Runs per cell: effects only, so the compiler has nothing to keep and adds 0.2 KB.
  "use no memo";
  const [controller] = useState(() => new CellComposerController<TRow>());
  const live = config !== undefined || tick !== undefined;
  const { subscribe } = controller;
  useEffect(() => (live ? subscribe() : undefined), [api, subscribe, rowId, columnId, live]);

  useLayoutEffect(
    () => controller.commit(api, { rowId, columnId, locale, messages, config, tick }, row),
    [controller, api, rowId, columnId, locale, messages, config, tick, row, shape],
  );

  return controller;
};
