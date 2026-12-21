/**
 * Pure vertical virtualizer (phase v2-01 §5 item 4; D-13, D-26, INV-24).
 *
 * Two coordinate spaces:
 *  - **virtual px**: the true content geometry (`offsetOf`, `indexAt`, `totalHeight`).
 *  - **physical px**: what the DOM scroll container uses (`setScrollTop`, `scrollTop`,
 *    `window().startOffset`, `window().scrollHeight`, `scrollTopFor`, `restoreAnchor`).
 *
 * Below `scaleThresholdPx` the two are identical. Above it the DOM scroll height is capped at the
 * threshold and the virtualizer maps physical to virtual with a paged offset (see
 * {@link createVirtualizer}). The module has no DOM, timers or framework dependencies.
 */
import type { RenderRow } from "../grid/render-row";

/** The rows to mount for the current scroll position. Offsets are PHYSICAL px. */
export interface VirtualWindow {
  /** First mounted index (first visible minus overscan, clamped). */
  firstIndex: number;
  /** Last mounted index; `-1` when there are no rows. */
  lastIndex: number;
  /** First row intersecting the viewport. */
  firstVisibleIndex: number;
  /** Last row intersecting the viewport; `-1` when there are no rows. */
  lastVisibleIndex: number;
  /** Physical px from the top of the scroll content to the top of row `firstIndex`. */
  startOffset: number;
  /** Physical scroll content height (capped at the scale threshold when scaled). */
  scrollHeight: number;
}

/** A row and its distance (px) below the viewport top, captured before a geometry change. */
export interface Anchor {
  readonly index: number;
  readonly delta: number;
}

/** See {@link createVirtualizer}. */
export interface Virtualizer {
  /** Row count. Overrides at indices `>= n` are dropped. The scroll position is clamped (E-24). */
  setCount(n: number): void;
  /** Base row height (density, D-26). Overrides keep their absolute heights. */
  setRowHeight(px: number): void;
  /** Replaces every height override (index → absolute px). O(n) rebuild. */
  setOverrides(o: ReadonlyMap<number, number>): void;
  /** Point update of one override (`undefined` removes it). O(log n). */
  setOverride(index: number, px: number | undefined): void;
  /** Height of row `i` in px (override or base row height). */
  heightOf(i: number): number;
  setViewportHeight(px: number): void;
  /** Feeds the DOM scrollTop (physical px). Read `scrollTop()` afterwards: it may be rebased. */
  setScrollTop(physical: number): void;
  /** Physical scrollTop the DOM should show. */
  scrollTop(): number;
  /** Virtual px from the content top to row `i` (`i` may equal the count: the total height). */
  offsetOf(i: number): number;
  /** Row containing virtual px `virtualPx` (clamped to `[0, count - 1]`). */
  indexAt(virtualPx: number): number;
  /** Total virtual content height in px. */
  totalHeight(): number;
  /** Whether the scaled (paged-offset) domain is engaged. */
  scaled(): boolean;
  window(overscan: number): VirtualWindow;
  /** First fully visible row and its delta below the viewport top; `undefined` with no rows. */
  captureAnchor(): Anchor | undefined;
  /** Moves the scroll position so row `newIndex` sits at `a.delta` again; returns physical px. */
  restoreAnchor(a: Anchor, newIndex: number): number;
  /** Physical scrollTop that brings row `i` into view with the given alignment. */
  scrollTopFor(i: number, align: "start" | "center" | "end" | "nearest"): number;
}

/** Per-row-id measured heights over estimates, versioned for memo keys. */
export interface HeightModel<TRow> {
  heightOf(r: RenderRow<TRow>): number;
  /** Returns `false` (and keeps the version) when the height is unchanged. */
  setMeasured(id: string, px: number): boolean;
  deleteMeasured(id: string): void;
  /** Drops every measured height. */
  clear(): void;
  version(): number;
}

export interface CreateVirtualizerOptions {
  readonly rowHeight: number;
  readonly viewportHeight: number;
  /** Content height above which the paged-offset scaled domain engages. Default 10,000,000. */
  readonly scaleThresholdPx?: number;
}

export const DEFAULT_SCALE_THRESHOLD_PX = 10_000_000;

const assertHeight = (px: number, what: string): void => {
  if (!Number.isFinite(px) || px <= 0) throw new RangeError(`${what} must be a positive number`);
};

/**
 * Creates a {@link Virtualizer}.
 *
 * **Heights.** Every row is `rowHeight` unless overridden. Overrides are stored as deltas from
 * `rowHeight` in a Fenwick tree, allocated on the first override; with uniform rows `offsetOf`
 * and `indexAt` are O(1) arithmetic, otherwise O(log n).
 *
 * **Scaled domain (D-13).** When `totalHeight() > scaleThresholdPx` the physical scroll height is
 * `scaleThresholdPx`. With `Pmax`/`Vmax` the physical/virtual max scrollTop and `r = Vmax / Pmax`:
 *  1. physical 0 → virtual 0 and physical `Pmax` → virtual `Vmax`, exactly;
 *  2. a move of at most one viewport from the previous physical position moves the virtual
 *     position by the same px (1:1, a local page offset);
 *  3. a larger jump maps proportionally: `virtual = physical × r`;
 *  4. when the local offset drifts more than one viewport from the proportional position, the
 *     physical position is rebased to `virtual / r` (content does not move; only `scrollTop()`
 *     changes, and the caller writes it back to the DOM);
 *  5. `scrollTopFor` remembers the exact virtual target of a long jump, so the DOM echo of the
 *     returned physical value (± 1 px) lands on the row exactly.
 *
 * **Caller contract.** After `setScrollTop`, any setter that changes geometry, or `restoreAnchor`,
 * compare `scrollTop()` with the DOM and write it when it differs.
 *
 * **Anchoring (INV-24).** Around a density change, an estimate correction, an insertion above
 * the viewport or a total shrink:
 * ```ts
 * const anchor = v.captureAnchor();
 * v.setRowHeight(28);                 // or setOverride / setOverrides / setCount
 * if (anchor) el.scrollTop = v.restoreAnchor(anchor, newIndexOf(anchor.index));
 * ```
 * Without capture/restore a geometry change keeps the virtual scrollTop (clamped to the new max).
 */
export const createVirtualizer = (options: CreateVirtualizerOptions): Virtualizer => {
  assertHeight(options.rowHeight, "rowHeight");
  const threshold = options.scaleThresholdPx ?? DEFAULT_SCALE_THRESHOLD_PX;
  assertHeight(threshold, "scaleThresholdPx");

  let count = 0;
  let rowHeight = options.rowHeight;
  let viewport = Math.max(0, options.viewportHeight);
  /** index → absolute override height (only indices < count). */
  let overrides = new Map<number, number>();
  /** 1-based Fenwick tree of `height - rowHeight`; undefined while every row is uniform. */
  let tree: Float64Array | undefined;
  let deltaSum = 0;
  let topBit = 0;

  /** Virtual and physical scrollTop. */
  let virtualTop = 0;
  let physicalTop = 0;
  /** Exact virtual target remembered by `scrollTopFor` for a long jump in the scaled domain. */
  let pending: { physical: number; virtual: number } | undefined;

  const computeTopBit = (): void => {
    topBit = 1;
    while (topBit * 2 <= count) topBit *= 2;
  };

  const rebuild = (): void => {
    deltaSum = 0;
    if (overrides.size === 0) {
      tree = undefined;
      return;
    }
    const t = new Float64Array(count + 1);
    for (const [i, px] of overrides) {
      const d = px - rowHeight;
      t[i + 1] = (t[i + 1] ?? 0) + d;
      deltaSum += d;
    }
    for (let i = 1; i <= count; i++) {
      const j = i + (i & -i);
      if (j <= count) t[j] = (t[j] ?? 0) + (t[i] ?? 0);
    }
    tree = t;
    computeTopBit();
  };

  /** Sum of deltas of rows `[0, i)`. */
  const prefixDelta = (i: number): number => {
    if (tree === undefined) return 0;
    let s = 0;
    for (let k = i; k > 0; k -= k & -k) s += tree[k] ?? 0;
    return s;
  };

  const totalHeight = (): number => count * rowHeight + deltaSum;
  const isScaled = (): boolean => totalHeight() > threshold;
  const physicalHeight = (): number => (isScaled() ? threshold : totalHeight());
  const virtualMax = (): number => Math.max(0, totalHeight() - viewport);
  const physicalMax = (): number => Math.max(0, physicalHeight() - viewport);
  const ratio = (): number => {
    const pmax = physicalMax();
    return pmax > 0 ? virtualMax() / pmax : 1;
  };
  const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

  const offsetOf = (i: number): number => {
    const k = clamp(Math.floor(i), 0, count);
    return k * rowHeight + prefixDelta(k);
  };

  const heightOf = (i: number): number => overrides.get(i) ?? rowHeight;

  const indexAt = (px: number): number => {
    if (count === 0) return 0;
    if (tree === undefined) return clamp(Math.floor(px / rowHeight), 0, count - 1);
    // Fenwick descent: the largest row count c with offsetOf(c) <= px.
    let pos = 0;
    let rem = px;
    for (let step = topBit; step > 0; step >>= 1) {
      const next = pos + step;
      if (next > count) continue;
      const s = step * rowHeight + (tree[next] ?? 0);
      if (s <= rem) {
        pos = next;
        rem -= s;
      }
    }
    return clamp(pos, 0, count - 1);
  };

  /** Physical position for a virtual one: keeps the local offset unless it drifted too far. */
  const placePhysical = (): void => {
    const vmax = virtualMax();
    virtualTop = clamp(virtualTop, 0, vmax);
    if (!isScaled()) {
      physicalTop = virtualTop;
      return;
    }
    const pmax = physicalMax();
    if (virtualTop <= 0) {
      physicalTop = 0;
      return;
    }
    if (virtualTop >= vmax) {
      physicalTop = pmax;
      return;
    }
    const proportional = virtualTop / ratio();
    const inside = physicalTop > 0 && physicalTop < pmax;
    if (!inside || Math.abs(physicalTop - proportional) > viewport) {
      physicalTop = clamp(Math.round(proportional), Math.min(1, pmax), Math.max(0, pmax - 1));
    }
  };

  const setScrollTop = (raw: number): void => {
    const target = pending;
    pending = undefined;
    const pmax = physicalMax();
    const p = clamp(Number.isFinite(raw) ? raw : 0, 0, pmax);
    if (!isScaled()) {
      virtualTop = p;
      physicalTop = p;
      return;
    }
    const vmax = virtualMax();
    if (p <= 0) {
      virtualTop = 0;
      physicalTop = 0;
      return;
    }
    if (p >= pmax) {
      virtualTop = vmax;
      physicalTop = pmax;
      return;
    }
    if (target !== undefined && Math.abs(p - target.physical) <= 1) {
      virtualTop = clamp(target.virtual + (p - target.physical), 0, vmax);
    } else if (Math.abs(p - physicalTop) <= viewport) {
      virtualTop = clamp(virtualTop + (p - physicalTop), 0, vmax);
    } else {
      virtualTop = p * ratio();
    }
    physicalTop = p;
    placePhysical();
  };

  const geometryChanged = (): void => {
    pending = undefined;
    placePhysical();
  };

  const toPhysical = (v: number): number => {
    const vmax = virtualMax();
    const target = clamp(v, 0, vmax);
    if (!isScaled()) return target;
    const pmax = physicalMax();
    if (target <= 0) return 0;
    if (target >= vmax) return pmax;
    const local = physicalTop + (target - virtualTop);
    if (Math.abs(target - virtualTop) <= viewport && local > 0 && local < pmax) return local;
    const physical = clamp(Math.round(target / ratio()), Math.min(1, pmax), Math.max(0, pmax - 1));
    pending = { physical, virtual: target };
    return physical;
  };

  const lastVisibleAt = (first: number): number => {
    const bottom = virtualTop + viewport;
    let last = indexAt(bottom);
    while (last > first && offsetOf(last) >= bottom) last -= 1;
    return last;
  };

  return {
    setCount(n) {
      const next = Math.max(0, Math.floor(n));
      if (next === count) return;
      count = next;
      if (tree !== undefined) {
        for (const i of overrides.keys()) if (i >= count) overrides.delete(i);
        rebuild();
      }
      geometryChanged();
    },
    setRowHeight(px) {
      assertHeight(px, "rowHeight");
      if (px === rowHeight) return;
      rowHeight = px;
      if (tree !== undefined) rebuild();
      geometryChanged();
    },
    setOverrides(o) {
      const next = new Map<number, number>();
      for (const [i, px] of o) {
        if (Number.isInteger(i) && i >= 0 && i < count && Number.isFinite(px) && px >= 0) {
          next.set(i, px);
        }
      }
      overrides = next;
      rebuild();
      geometryChanged();
    },
    setOverride(index, px) {
      if (!Number.isInteger(index) || index < 0 || index >= count) return;
      const prev = overrides.get(index) ?? rowHeight;
      const valid = px !== undefined && Number.isFinite(px) && px >= 0;
      if (valid) overrides.set(index, px);
      else overrides.delete(index);
      const nextHeight = valid ? px : rowHeight;
      const d = nextHeight - prev;
      if (d === 0) return;
      if (tree === undefined) {
        rebuild();
      } else {
        for (let k = index + 1; k <= count; k += k & -k) tree[k] = (tree[k] ?? 0) + d;
        deltaSum += d;
      }
      geometryChanged();
    },
    heightOf,
    setViewportHeight(px) {
      const next = Math.max(0, px);
      if (next === viewport) return;
      viewport = next;
      geometryChanged();
    },
    setScrollTop,
    scrollTop: () => physicalTop,
    offsetOf,
    indexAt,
    totalHeight,
    scaled: isScaled,
    window(overscan) {
      const scrollHeight = physicalHeight();
      if (count === 0) {
        return {
          firstIndex: 0,
          lastIndex: -1,
          firstVisibleIndex: 0,
          lastVisibleIndex: -1,
          startOffset: 0,
          scrollHeight,
        };
      }
      const over = Math.max(0, Math.floor(overscan));
      const firstVisibleIndex = indexAt(virtualTop);
      const lastVisibleIndex = lastVisibleAt(firstVisibleIndex);
      const firstIndex = Math.max(0, firstVisibleIndex - over);
      const lastIndex = Math.min(count - 1, lastVisibleIndex + over);
      return {
        firstIndex,
        lastIndex,
        firstVisibleIndex,
        lastVisibleIndex,
        startOffset: physicalTop + (offsetOf(firstIndex) - virtualTop),
        scrollHeight,
      };
    },
    captureAnchor() {
      if (count === 0) return undefined;
      let index = indexAt(virtualTop);
      if (offsetOf(index) < virtualTop && index < count - 1) index += 1;
      return { index, delta: offsetOf(index) - virtualTop };
    },
    restoreAnchor(a, newIndex) {
      pending = undefined;
      if (count === 0) {
        virtualTop = 0;
        physicalTop = 0;
        return 0;
      }
      virtualTop = offsetOf(clamp(Math.floor(newIndex), 0, count - 1)) - a.delta;
      placePhysical();
      return physicalTop;
    },
    scrollTopFor(i, align) {
      if (count === 0) return 0;
      const index = clamp(Math.floor(i), 0, count - 1);
      const top = offsetOf(index);
      const bottom = offsetOf(index + 1);
      let target: number;
      switch (align) {
        case "start":
          target = top;
          break;
        case "end":
          target = bottom - viewport;
          break;
        case "center":
          target = top - (viewport - (bottom - top)) / 2;
          break;
        case "nearest":
          if (top < virtualTop || bottom - top > viewport) target = top;
          else if (bottom > virtualTop + viewport) target = bottom - viewport;
          else return physicalTop;
          break;
      }
      return toPhysical(target);
    },
  };
};

export interface CreateHeightModelOptions {
  /** Base row height, read on every call (the virtualizer owns density). */
  readonly rowHeight: () => number;
  /** Estimate for a detail row until it is measured. Default 96. */
  readonly detailRowEstimatedHeight?: number;
}

/**
 * Creates a {@link HeightModel}: a measured height (by row id) wins; otherwise detail rows use the
 * estimate and every other row the base row height. `version()` bumps on every effective change.
 */
export const createHeightModel = <TRow>(options: CreateHeightModelOptions): HeightModel<TRow> => {
  const estimate = options.detailRowEstimatedHeight ?? 96;
  const measured = new Map<string, number>();
  let version = 0;
  return {
    heightOf: (r) =>
      measured.get(r.rowId) ?? (r.kind === "detail" ? estimate : options.rowHeight()),
    setMeasured(id, px) {
      if (!Number.isFinite(px) || px < 0 || measured.get(id) === px) return false;
      measured.set(id, px);
      version += 1;
      return true;
    },
    deleteMeasured(id) {
      if (measured.delete(id)) version += 1;
    },
    clear() {
      if (measured.size === 0) return;
      measured.clear();
      version += 1;
    },
    version: () => version,
  };
};
