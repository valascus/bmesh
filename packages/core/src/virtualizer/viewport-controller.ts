/**
 * Viewport controller (phase v2-01 §1 virtualizer/viewport-controller.ts, stream c).
 *
 * Wires the pure {@link Virtualizer} into the grid. It owns:
 * - the live viewport cell: `setViewport` writes scroll offsets here and the next projection
 *   frame publishes them into `snapshot.viewport` with the row window (≤ 1 publication per
 *   frame; `snapshot.viewport` may lag the DOM by one frame, as before);
 * - the measured heights ({@link HeightModel}) and the density (`viewport.rowHeight`), the single
 *   source of the base row height for both the projection metrics and the windowing;
 * - the scroll channel (`getScroll`/`subscribeScroll`), scroll event emission, `setViewport`,
 *   `scrollToRow` and `setRenderRowHeight`.
 *
 * Per frame the projection hands it the row count and the height overrides (detail rows and
 * measured rows); {@link ViewportController.frame} syncs the virtualizer, keeps the anchor row
 * (INV-24) around density changes, estimate corrections and total shrinks (E-24), and returns
 * the window. All offsets it publishes are PHYSICAL px (D-13), so today's React keeps working in
 * the scaled domain.
 */
import { err, gridError, invalid, ok, type AdapterResult } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { GridEventChannels } from "../grid/internal/events";
import type { TaskScope } from "../grid/internal/seams";
import { computeVisibleRange, type ViewportState, type VisibleRange } from "../grid/viewport";
import {
  type Anchor,
  createHeightModel,
  createVirtualizer,
  type HeightModel,
  type VirtualWindow,
} from "./virtualizer";

/** Scroll offsets of the scroll channel (physical px). */
export interface GridScroll {
  readonly top: number;
  readonly left: number;
}

export type ViewportApiKeys =
  | "setViewport"
  | "scrollToRow"
  | "setRenderRowHeight"
  | "getScroll"
  | "subscribeScroll";

export interface ViewportControllerDeps<TRow> {
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
    subscribe(listener: () => void): () => void;
    notifyViewport(): void;
    nextIntentId(): number;
  };
  /** For a state that new rows may follow in the same task: renderers hear of it with the next frame. */
  updateOwed(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  readonly events: Pick<GridEventChannels<TRow>, "scroll">;
  readonly tasks: TaskScope;
  /** Late-bound: the projection is created after the controller. */
  readonly projection: () => {
    /** Projected (detail-inclusive) index of a cached row. */
    indexOf(rowId: string): number | undefined;
    /** Rows the scroll extent covers and the height overrides, for the live snapshot. */
    geometry(snap: GridSnapshot<TRow>): { count: number; overrides: ReadonlyMap<number, number> };
    /**
     * Keep the place of what is on screen by the ids of the rows. False when they are of an earlier query,
     * and for a row that goes to another place on its own: the view does not follow it.
     */
    anchorsByRow(rowId?: string): boolean;
    /** Where a row is drawn now, and by how many places it went in the list; 0 in groups. */
    went(): (rowId: string) => { readonly index: number; readonly shift: number } | undefined;
    /** The server offsets of an index range, when child rows sit between the rows. */
    serverRange(range: VisibleRange): VisibleRange;
    republish(): void;
  };
  readonly fetch: () => {
    demand(reason?: undefined, scrolled?: boolean): void;
    /** The grid moved the scroll position by itself: that is no scroll of the user. */
    shifted(delta: number): void;
  };
  readonly initialViewport: ViewportState;
  readonly detailRowsEnabled: boolean;
  readonly detailRowEstimatedHeight: number;
  readonly overscanRows: number;
  isDestroyed(): boolean;
  /** Running: a frame may be scheduled. */
  isLive(): boolean;
}

export interface ViewportController<TRow> {
  /** Measured heights; `version()` also bumps on a density change (projection memo key). */
  readonly heights: HeightModel<TRow>;
  /** The live base row height (density). */
  rowHeight(): number;
  /** The live viewport: the pending scroll offsets, else the published ones. */
  live(snap: GridSnapshot<TRow>): ViewportState;
  withLive(snap: GridSnapshot<TRow>): GridSnapshot<TRow>;
  clearPending(): void;
  /**
   * Scrolls to the top for a query that is about to be asked. The rows of the query before stay
   * where they are seen until its rows land.
   */
  toTop(): void;
  /** Publishes pending scroll offsets alone (rows for the new window are in flight). */
  publishPending(): void;
  /**
   * Syncs the virtualizer with `viewport`, `count` and `overrides`, keeps the anchor and returns
   * the window plus the viewport to publish (a corrected `scrollTop` after an anchor restore, a
   * shrink clamp or a scaled-domain rebase; otherwise `viewport` itself).
   */
  frame(
    viewport: ViewportState,
    count: number,
    overrides: ReadonlyMap<number, number>,
  ): { viewport: ViewportState; window: VirtualWindow };
  /** The fetch plan's visible range: index space below the threshold, virtualizer above it. */
  planRange(viewport: ViewportState, totalRows: number, prefetchRows: number): VisibleRange;
  readonly api: Pick<GridApi<TRow>, ViewportApiKeys>;
  /** Drops measured heights (reset coordinator). */
  reset(): void;
  /** Cancels the pending scroll emit (stop / destroy / adapter swap). */
  halt(): void;
  dispose(): void;
}

const sameOverrides = (a: ReadonlyMap<number, number>, b: ReadonlyMap<number, number>): boolean => {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
};

const EMPTY_OVERRIDES: ReadonlyMap<number, number> = /* @__PURE__ */ new Map();

export const createViewportController = <TRow>(
  deps: ViewportControllerDeps<TRow>,
): ViewportController<TRow> => {
  const { store, events, tasks } = deps;
  let rowHeight = deps.initialViewport.rowHeight;
  let densityVersion = 0;

  const model = createHeightModel<TRow>({
    rowHeight: () => rowHeight,
    detailRowEstimatedHeight: deps.detailRowEstimatedHeight,
  });
  const heights: HeightModel<TRow> = {
    ...model,
    heightOf: (r) => (r.kind === "detail" ? model.heightOf(r) : rowHeight),
    // Both counters are monotonic, so their sum changes on every height or density change.
    version: () => model.version() + densityVersion,
  };

  const virtualizer = createVirtualizer({
    rowHeight,
    viewportHeight: deps.initialViewport.containerHeight,
  });
  let vCount = 0;
  let vRowHeight = rowHeight;
  let vOverrides: ReadonlyMap<number, number> = EMPTY_OVERRIDES;

  // ─── live viewport ───────────────────────────────────────────────────────────
  let pendingViewport: ViewportState | undefined;
  const live = (snap: GridSnapshot<TRow>): ViewportState => pendingViewport ?? snap.viewport;
  const withLive = (snap: GridSnapshot<TRow>): GridSnapshot<TRow> =>
    pendingViewport && pendingViewport !== snap.viewport
      ? { ...snap, viewport: pendingViewport }
      : snap;

  // ─── scroll channel ──────────────────────────────────────────────────────────
  const scrollListeners = new Set<() => void>();
  let scroll: GridScroll = {
    top: deps.initialViewport.scrollTop,
    left: deps.initialViewport.scrollLeft,
  };
  let unsubscribeStore: (() => void) | undefined;
  const getScroll = (): GridScroll => {
    const v = live(store.getSnapshot());
    if (v.scrollTop !== scroll.top || v.scrollLeft !== scroll.left) {
      scroll = { top: v.scrollTop, left: v.scrollLeft };
    }
    return scroll;
  };
  const checkScroll = (): void => {
    if (scrollListeners.size === 0) return;
    const before = scroll;
    if (getScroll() !== before) for (const l of Array.from(scrollListeners)) l();
  };

  // ─── frame ───────────────────────────────────────────────────────────────────
  const frame = (
    viewport: ViewportState,
    count: number,
    overrides: ReadonlyMap<number, number>,
  ): { viewport: ViewportState; window: VirtualWindow } => {
    const v = virtualizer;
    v.setViewportHeight(viewport.containerHeight);
    const densityChange = viewport.rowHeight !== vRowHeight;
    const countChange = count !== vCount;
    const overridesChange = !sameOverrides(overrides, vOverrides);
    let anchor: Anchor | undefined;
    let movedTo: number | undefined;
    let { scrollTop } = viewport;
    if (vCount && count) {
      v.setScrollTop(scrollTop);
      // In the scaled domain it can be rebased: the same offset once more would be a jump.
      if (v.scaled()) scrollTop = v.scrollTop();
      // Density changes and estimate corrections (overrides alone) keep the anchor (INV-24).
      if (densityChange || (overridesChange && !countChange)) anchor = v.captureAnchor();
      const projection = deps.projection();
      // Rows above the viewport came, went or moved: what is on screen stays where it is. At the very top the
      // top stays in view, and with it what is new there.
      if (scrollTop > 0 && projection.anchorsByRow()) {
        const first = v.captureAnchor()!.index;
        const last = v.window(0).lastVisibleIndex;
        const { rowIdByIndex, rowsStartIndex } = store.getSnapshot();
        const went = projection.went();
        const drawn = rowIdByIndex.flatMap((id, i) => {
          const to = projection.anchorsByRow(id) ? went(id) : undefined;
          return to ? [{ ...to, old: rowsStartIndex + i }] : [];
        });
        const rows = drawn.filter(({ old }) => old >= first);
        const seen = rows.filter(({ old }) => old <= last);
        // A row can go elsewhere by itself: the view goes by the shift in the list that most rows on screen have,
        // the upper ones in a tie. When half of the rows went further from it than a screen, as when two are on
        // screen and one of them left, all that are drawn are asked. In a list that is in another order they do
        // not tell either, and the offset stays.
        let row = seen.length > 0 ? undefined : rows[0];
        for (const asked of [seen, drawn]) {
          let most = 0;
          for (const { shift } of row ? [] : asked) {
            const near = asked.filter((each) => Math.abs(each.shift - shift) <= last - first);
            const same = asked.filter((each) => each.shift === shift).length;
            if (same > most && near.length * 2 > asked.length) {
              most = same;
              row = rows.find((each) => each.shift === shift);
            }
          }
        }
        // The first one that has it says it in pixels: details and child rows above it count too.
        // After a scroll upwards the published rows can start below the top of the screen, or below all of it.
        if (
          row &&
          rowsStartIndex <= last &&
          row.index < count &&
          (overridesChange || row.index !== row.old)
        ) {
          anchor = v.captureAnchor(row.old);
          movedTo = row.index;
        }
      }
    }
    if (densityChange) {
      v.setRowHeight(viewport.rowHeight);
      vRowHeight = viewport.rowHeight;
    }
    if (countChange) {
      v.setCount(count);
      vCount = count;
    }
    if (overridesChange || (countChange && vOverrides.size > 0)) {
      v.setOverrides(overrides);
      vOverrides = overrides;
    }
    if (anchor) v.restoreAnchor(anchor, movedTo ?? anchor.index);
    else v.setScrollTop(scrollTop);
    const top = v.scrollTop();
    const window = v.window(deps.overscanRows);
    if (
      count &&
      // A list that got shorter can end above the scroll position (E-24).
      (anchor || countChange || v.scaled()) &&
      Math.abs(top - viewport.scrollTop) >= 0.5
    ) {
      // The corrected position may expose rows that are not cached yet: plan a window fetch
      // (scheduled for a frame; nothing is fetched when the rows are cached).
      deps.fetch().shifted(top - viewport.scrollTop);
      deps.fetch().demand();
      return { viewport: { ...viewport, scrollTop: top }, window };
    }
    return { viewport, window };
  };

  /** Syncs the virtualizer with the live snapshot without publishing. */
  const syncLive = (): ViewportState => {
    const snap = withLive(store.getSnapshot());
    const { count, overrides } = deps.projection().geometry(snap);
    return frame(snap.viewport, count, overrides).viewport;
  };

  const planRange: ViewportController<TRow>["planRange"] = (viewport, totalRows, prefetchRows) =>
    deps.projection().serverRange(indexRange(viewport, totalRows, prefetchRows));
  const indexRange = (
    viewport: ViewportState,
    totalRows: number,
    prefetchRows: number,
  ): VisibleRange => {
    // Uniform rows below the threshold: `scrollTop / rowHeight` is exact (unchanged planning).
    if (!virtualizer.scaled() && vOverrides.size === 0) {
      return computeVisibleRange(viewport, { totalRows, prefetchRows });
    }
    // Scaled domain or taller rows: physical px / rowHeight is not an index. Map through the
    // virtualizer, then widen the start by the taller (detail) rows above it, so the plan's
    // offsets also cover the leaf rows of the projected window.
    if (totalRows <= 0) {
      return { firstIndex: 0, lastIndex: -1, firstVisibleIndex: 0, lastVisibleIndex: -1 };
    }
    virtualizer.setScrollTop(viewport.scrollTop);
    const w = virtualizer.window(0);
    const max = totalRows - 1;
    const firstVisibleIndex = Math.min(max, w.firstVisibleIndex);
    const lastVisibleIndex = Math.min(max, Math.max(firstVisibleIndex, w.lastVisibleIndex));
    let above = 0;
    for (const index of vOverrides.keys()) if (index < firstVisibleIndex) above += 1;
    return {
      firstVisibleIndex,
      lastVisibleIndex,
      firstIndex: Math.max(0, firstVisibleIndex - above - prefetchRows),
      lastIndex: Math.min(max, lastVisibleIndex + prefetchRows),
    };
  };

  // ─── scroll emit ─────────────────────────────────────────────────────────────
  let pendingScrollEmitCancel: (() => void) | undefined;
  let nextScrollEmitSource: "user" | "api" = "user";
  const scheduleScrollEmit = (): void => {
    if (deps.isDestroyed()) return;
    if (pendingScrollEmitCancel) return;
    if (!events.scroll.hasSubscribers()) return;
    pendingScrollEmitCancel = tasks.frame(() => {
      pendingScrollEmitCancel = undefined;
      const source = nextScrollEmitSource;
      nextScrollEmitSource = "user";
      const viewport = syncLive();
      const w = virtualizer.window(0);
      const lastIndex = Math.max(w.firstVisibleIndex, w.lastVisibleIndex);
      events.scroll.emit({
        scrollTop: viewport.scrollTop,
        scrollLeft: viewport.scrollLeft,
        viewportRows: { firstIndex: w.firstVisibleIndex, lastIndex },
        source,
      });
    });
  };

  const scrolled = (): void => {
    store.notifyViewport();
    checkScroll();
    scheduleScrollEmit();
  };

  const publishPending = (): void => {
    if (!pendingViewport) return;
    const viewport = pendingViewport;
    pendingViewport = undefined;
    store.update((s) => (s.viewport === viewport ? s : { ...s, viewport }));
  };

  const destroyedErr = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;

  const api: Pick<GridApi<TRow>, ViewportApiKeys> = {
    getScroll,
    subscribeScroll(listener) {
      if (deps.isDestroyed()) return () => {};
      getScroll();
      scrollListeners.add(listener);
      // Published corrections (anchor restore, shrink clamp, scrollToRow) reach the channel
      // through the store; `setViewport` notifies directly.
      unsubscribeStore ??= store.subscribe(checkScroll);
      return () => {
        scrollListeners.delete(listener);
        if (scrollListeners.size === 0 && unsubscribeStore) {
          unsubscribeStore();
          unsubscribeStore = undefined;
        }
      };
    },
    setRenderRowHeight(rowId, height) {
      const guard = destroyedErr();
      if (guard) return guard;
      if (!deps.detailRowsEnabled) {
        return invalid("Detail rows are not enabled for this grid.");
      }
      if (!Number.isFinite(height) || height <= 0) {
        return invalid("setRenderRowHeight: height must be finite and > 0.");
      }
      // An estimate correction: the next frame keeps the anchor row (INV-24).
      if (heights.setMeasured(rowId, height)) deps.projection().republish();
      return ok(undefined);
    },
    setViewport(viewport) {
      const guard = destroyedErr();
      if (guard) return guard;
      const base = live(store.getSnapshot());
      const next: ViewportState = { ...base, ...viewport };
      const given = Object.keys(viewport) as (keyof ViewportState)[];
      if (given.every((key) => next[key] === base[key])) return ok(undefined);
      if (next.rowHeight !== base.rowHeight) {
        if (!Number.isFinite(next.rowHeight) || next.rowHeight <= 0) {
          return invalid("setViewport: rowHeight must be finite and > 0.");
        }
        // Density (D-26): re-project now with the new base height; the frame keeps the anchor.
        rowHeight = next.rowHeight;
        densityVersion += 1;
        pendingViewport = next;
        deps.projection().republish();
      } else if (
        next.containerHeight !== base.containerHeight ||
        next.containerWidth !== base.containerWidth
      ) {
        pendingViewport = undefined;
        store.update((s) => ({ ...s, viewport: next }));
      } else {
        // Scroll offsets: published by this frame's projection (≤ 1 publication per frame).
        pendingViewport = next;
      }
      scrolled();
      if (pendingViewport !== next || next.scrollTop !== base.scrollTop || !deps.isLive()) {
        deps.fetch().demand(undefined, true);
      } else {
        // A horizontal scroll moves no row window: its offset is published alone, without a plan or
        // a projection. With a vertical scroll in the same frame, the plan publishes both.
        tasks.frame(() => {
          if (pendingViewport?.scrollTop === base.scrollTop) publishPending();
        });
      }
      return ok(undefined);
    },
    scrollToRow(rowId, opts) {
      const guard = destroyedErr();
      if (guard) return guard;
      const id = store.nextIntentId();
      const request = opts !== undefined ? { id, rowId, opts } : { id, rowId };
      const snap = store.getSnapshot();

      // In-projection (already in the visible window): a mounted node exists; usePendingIntents
      // DOM-refines it. `rowIdByIndex` is the visible projection, not the whole cache.
      if (snap.rowIdByIndex.includes(rowId)) {
        store.update((s) => ({ ...s, pendingScrollRequest: request }));
        return ok(undefined);
      }

      // Cached off-projection: the projected (detail-inclusive) index, then the virtualizer's
      // exact scrollTop for it (scaled domain included); the pending request DOM-refines.
      const index = deps.projection().indexOf(rowId);
      if (index === undefined) {
        return invalid(`scrollToRow: row "${rowId}" is not in the loaded window.`);
      }
      const base = syncLive();
      const align = opts?.align === "center" || opts?.align === "end" ? opts.align : "start";
      const scrollTop = virtualizer.scrollTopFor(index, align);
      nextScrollEmitSource = "api";
      const scrolledViewport: ViewportState = { ...base, scrollTop };
      pendingViewport = undefined;
      store.update((s) => ({ ...s, viewport: scrolledViewport, pendingScrollRequest: request }));
      scrolled();
      deps.fetch().demand(undefined, true);
      return ok(undefined);
    },
  };

  return {
    heights,
    rowHeight: () => rowHeight,
    live,
    withLive,
    clearPending: () => {
      pendingViewport = undefined;
    },
    toTop() {
      const { scrollTop } = live(store.getSnapshot());
      if (scrollTop === 0) return;
      deps.updateOwed((s) => ({
        ...s,
        viewport: { ...live(s), scrollTop: 0 },
        rowsStartOffset: (s.rowsStartOffset ?? 0) - scrollTop,
      }));
      pendingViewport = undefined;
      scrolled();
    },
    publishPending,
    frame,
    planRange,
    api,
    reset: () => heights.clear(),
    halt() {
      pendingScrollEmitCancel = undefined;
    },
    dispose() {
      scrollListeners.clear();
      unsubscribeStore?.();
      heights.clear();
    },
  };
};
