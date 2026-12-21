import { describe, expect, it } from "vitest";
import type { RenderRow } from "../grid/render-row";
import { createHeightModel, createVirtualizer, type Virtualizer } from "./virtualizer";

const make = (count: number, rowHeight = 28, viewportHeight = 560, scaleThresholdPx?: number) => {
  const v = createVirtualizer({
    rowHeight,
    viewportHeight,
    ...(scaleThresholdPx !== undefined ? { scaleThresholdPx } : {}),
  });
  v.setCount(count);
  return v;
};

/** Seeded PRNG (mulberry32) so property tests are reproducible. */
const rng = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Pixel position of row `i` relative to the viewport top, as the DOM would show it. */
const screenTop = (v: Virtualizer, i: number): number => {
  const w = v.window(0);
  return w.startOffset + (v.offsetOf(i) - v.offsetOf(w.firstIndex)) - v.scrollTop();
};

describe("virtualizer", () => {
  it("T-VZ-01 offset↔index round-trip (uniform)", () => {
    const v = make(1000);
    for (const i of [0, 1, 17, 500, 999]) {
      expect(v.offsetOf(i)).toBe(i * 28);
      expect(v.indexAt(v.offsetOf(i))).toBe(i);
      expect(v.indexAt(v.offsetOf(i) + 27)).toBe(i);
    }
    expect(v.offsetOf(1000)).toBe(28_000);
    expect(v.totalHeight()).toBe(28_000);
    expect(v.indexAt(-5)).toBe(0);
    expect(v.indexAt(1e9)).toBe(999);
    expect(v.scaled()).toBe(false);
  });

  it("T-VZ-02 window ± overscan", () => {
    const v = make(1000);
    v.setScrollTop(28 * 100 + 10);
    const w = v.window(5);
    expect(w.firstVisibleIndex).toBe(100);
    expect(w.lastVisibleIndex).toBe(120); // (2810 + 560) / 28 = 120.35
    expect(w.firstIndex).toBe(95);
    expect(w.lastIndex).toBe(125);
    expect(w.startOffset).toBe(95 * 28);
    expect(w.scrollHeight).toBe(28_000);

    v.setScrollTop(0);
    expect(v.window(5)).toMatchObject({
      firstIndex: 0,
      firstVisibleIndex: 0,
      lastVisibleIndex: 19,
    });
    v.setScrollTop(1e9);
    expect(v.scrollTop()).toBe(28_000 - 560);
    expect(v.window(5)).toMatchObject({
      lastVisibleIndex: 999,
      lastIndex: 999,
      firstVisibleIndex: 980,
    });

    const empty = make(0);
    expect(empty.window(5)).toEqual({
      firstIndex: 0,
      lastIndex: -1,
      firstVisibleIndex: 0,
      lastVisibleIndex: -1,
      startOffset: 0,
      scrollHeight: 0,
    });
  });

  it("T-VZ-03 variable heights", () => {
    const v = make(100);
    v.setOverrides(
      new Map([
        [3, 100],
        [10, 0],
        [50, 200],
      ]),
    );
    expect(v.heightOf(3)).toBe(100);
    expect(v.offsetOf(4)).toBe(3 * 28 + 100);
    expect(v.offsetOf(11)).toBe(9 * 28 + 100);
    expect(v.totalHeight()).toBe(100 * 28 + (100 - 28) + (0 - 28) + (200 - 28));
    // A zero-height row is never the row at a pixel: the next row starts at the same offset.
    expect(v.indexAt(v.offsetOf(10))).toBe(11);
    expect(v.indexAt(v.offsetOf(3) + 99)).toBe(3);
    // Point update equals a rebuild.
    v.setOverride(3, undefined);
    v.setOverride(70, 56);
    const fresh = make(100);
    fresh.setOverrides(
      new Map([
        [10, 0],
        [50, 200],
        [70, 56],
      ]),
    );
    for (let i = 0; i <= 100; i++) expect(v.offsetOf(i)).toBe(fresh.offsetOf(i));
    // Window start sits on the first mounted row's real offset.
    v.setScrollTop(v.offsetOf(50) + 5);
    expect(v.window(2)).toMatchObject({ firstVisibleIndex: 50, startOffset: v.offsetOf(48) });
    // Overrides beyond the count are dropped.
    v.setCount(60);
    expect(v.totalHeight()).toBe(60 * 28 - 28 + (200 - 28));
  });

  it("T-VZ-04 anchor on estimate correction above the viewport (±1 px)", () => {
    const v = make(10_000);
    v.setOverrides(new Map([[5, 96]])); // detail row estimate
    v.setScrollTop(v.offsetOf(200) + 13);
    const anchor = v.captureAnchor();
    expect(anchor).toEqual({ index: 201, delta: 15 });
    const before = screenTop(v, 201);
    v.setOverride(5, 240); // measured: +144 px above the viewport
    const top = v.restoreAnchor(anchor!, 201);
    expect(top).toBe(v.offsetOf(201) - 15);
    expect(Math.abs(screenTop(v, 201) - before)).toBeLessThanOrEqual(1);
    // Rows inserted above the viewport: the anchor row's index moves by the inserted count.
    v.setCount(10_050);
    v.restoreAnchor(anchor!, 251);
    expect(v.captureAnchor()).toEqual({ index: 251, delta: 15 });
  });

  it("T-VZ-05 density change keeps the anchor", () => {
    const v = make(50_000, 32);
    v.setScrollTop(32 * 1234 + 20); // anchor 1235, delta 12
    const anchor = v.captureAnchor()!;
    expect(anchor.index).toBe(1235);
    v.setRowHeight(24);
    v.restoreAnchor(anchor, anchor.index);
    expect(v.captureAnchor()).toEqual(anchor);
    expect(v.scrollTop()).toBe(1235 * 24 - anchor.delta);
    // Without capture/restore the virtual scrollTop is kept (clamped).
    v.setRowHeight(28);
    expect(v.scrollTop()).toBe(1235 * 24 - anchor.delta);
  });

  it("T-VZ-07 total shrink clamps to the new max (E-24)", () => {
    const v = make(10_000);
    v.setScrollTop(28 * 9000);
    const anchor = v.captureAnchor()!;
    v.setCount(100); // rows deleted server-side
    expect(v.scrollTop()).toBe(100 * 28 - 560);
    // Anchor row gone: restore to the last row clamps to the max.
    expect(v.restoreAnchor(anchor, 99)).toBe(100 * 28 - 560);
    expect(v.window(0).lastVisibleIndex).toBe(99);
    v.setCount(10);
    expect(v.scrollTop()).toBe(0);
    v.setCount(0);
    expect(v.scrollTop()).toBe(0);
    expect(v.captureAnchor()).toBeUndefined();
  });

  describe("scaled domain (D-13)", () => {
    const rows = 2_000_000;
    const rh = 32;
    const vh = 640;

    it("T-VZ-08 2M rows at 32 px: the bottom row is exactly reachable", () => {
      const v = make(rows, rh, vh);
      expect(v.scaled()).toBe(true);
      expect(v.totalHeight()).toBe(64_000_000);
      const pmax = v.window(0).scrollHeight - vh;
      expect(v.window(0).scrollHeight).toBe(10_000_000);
      // Drag to the bottom: physical max snaps to virtual max.
      v.setScrollTop(pmax);
      const w = v.window(0);
      expect(w.lastVisibleIndex).toBe(rows - 1);
      // The last row ends exactly at the bottom of the physical content.
      expect(w.startOffset + (v.offsetOf(rows) - v.offsetOf(w.firstIndex))).toBe(w.scrollHeight);
      expect(screenTop(v, rows - 1)).toBe(vh - rh);
      // scrollToRow(last) is exact too.
      v.setScrollTop(0);
      const target = v.scrollTopFor(rows - 1, "end");
      expect(target).toBe(pmax);
      v.setScrollTop(target);
      expect(screenTop(v, rows - 1)).toBe(vh - rh);
      // And the top snaps back exactly.
      v.setScrollTop(0);
      expect(v.window(0).firstVisibleIndex).toBe(0);
      expect(screenTop(v, 0)).toBe(0);
    });

    it("T-VZ-08 scrollTopFor a middle row lands exactly after the DOM echo", () => {
      const v = make(rows, rh, vh);
      for (const i of [1, 777_777, 1_234_567, rows - 100]) {
        v.setScrollTop(5000);
        const p = v.scrollTopFor(i, "start");
        v.setScrollTop(Math.round(p)); // the DOM rounds
        expect(Math.abs(screenTop(v, i))).toBeLessThanOrEqual(1);
      }
    });

    it("T-VZ-09 a 100 px wheel tick moves exactly 100 virtual px", () => {
      const v = make(rows, rh, vh);
      v.setScrollTop(4_000_000); // long jump: proportional
      const anchor = v.captureAnchor()!;
      const top = v.scrollTop();
      v.setScrollTop(top + 100);
      const after = v.captureAnchor()!;
      // Same row moved up by 100 px on screen (or the next rows, 100 px further).
      expect(v.offsetOf(after.index) - after.delta).toBe(
        v.offsetOf(anchor.index) - anchor.delta + 100,
      );
      // Many ticks in a row stay 1:1 even across a physical rebase.
      const start = v.offsetOf(v.captureAnchor()!.index) - v.captureAnchor()!.delta;
      for (let k = 0; k < 200; k++) v.setScrollTop(v.scrollTop() + 100);
      const end = v.offsetOf(v.captureAnchor()!.index) - v.captureAnchor()!.delta;
      expect(end - start).toBe(200 * 100);
      // Scrolling up a tick is 1:1 too.
      v.setScrollTop(v.scrollTop() - 100);
      const back = v.offsetOf(v.captureAnchor()!.index) - v.captureAnchor()!.delta;
      expect(end - back).toBe(100);
    });

    it("T-VZ-10 detail / variable rows inside the scaled domain keep the anchor", () => {
      const v = make(rows, rh, vh);
      const r = rng(42);
      const overrides = new Map<number, number>();
      for (let k = 0; k < 1000; k++)
        overrides.set(Math.floor(r() * rows), 32 + Math.floor(r() * 300));
      v.setOverrides(overrides);
      v.setScrollTop(6_000_000);
      const anchor = v.captureAnchor()!;
      const before = screenTop(v, anchor.index);
      // A detail row expands above the viewport (estimate), then is measured.
      v.setOverride(anchor.index - 10, 96);
      let p = v.restoreAnchor(anchor, anchor.index);
      v.setScrollTop(p);
      expect(Math.abs(screenTop(v, anchor.index) - before)).toBeLessThanOrEqual(1);
      v.setOverride(anchor.index - 10, 410);
      p = v.restoreAnchor(anchor, anchor.index);
      v.setScrollTop(p);
      expect(Math.abs(screenTop(v, anchor.index) - before)).toBeLessThanOrEqual(1);
      expect(v.captureAnchor()).toEqual(anchor);
      // The window's rows are placed at their real (Fenwick) offsets.
      const w = v.window(3);
      expect(w.firstVisibleIndex).toBe(v.indexAt(v.offsetOf(anchor.index) - anchor.delta));
      // Bottom still exact with variable rows.
      v.setScrollTop(w.scrollHeight - vh);
      expect(screenTop(v, rows - 1)).toBe(vh - v.heightOf(rows - 1));
    });

    it("unscaled below the threshold", () => {
      const v = make(300_000, 32, vh); // 9.6M px
      expect(v.scaled()).toBe(false);
      v.setScrollTop(5_000_000);
      expect(v.scrollTop()).toBe(5_000_000);
      expect(v.window(0).startOffset).toBe(v.offsetOf(v.window(0).firstIndex));
    });
  });

  describe("properties", () => {
    for (const seed of [1, 2, 3]) {
      it(`monotonic offsets and indexAt(offsetOf(i)) === i (seed ${seed})`, () => {
        const r = rng(seed);
        const n = 5000;
        const v = make(n, 24 + Math.floor(r() * 20));
        const overrides = new Map<number, number>();
        for (let k = 0; k < 400; k++) overrides.set(Math.floor(r() * n), 1 + Math.floor(r() * 500));
        v.setOverrides(overrides);
        for (let k = 0; k < 200; k++) {
          const i = Math.floor(r() * n);
          v.setOverride(i, r() < 0.2 ? undefined : 1 + Math.floor(r() * 300));
        }
        let prev = -1;
        for (let i = 0; i <= n; i++) {
          const o = v.offsetOf(i);
          expect(o).toBeGreaterThan(prev);
          prev = o;
          if (i < n) {
            expect(v.indexAt(o)).toBe(i);
            expect(v.offsetOf(i + 1) - o).toBe(v.heightOf(i));
          }
        }
        expect(v.offsetOf(n)).toBe(v.totalHeight());
      });
    }
  });
});

describe("createHeightModel", () => {
  it("measured heights win over estimates and are versioned", () => {
    let rowHeight = 28;
    const m = createHeightModel<{ id: string }>({
      rowHeight: () => rowHeight,
      detailRowEstimatedHeight: 96,
    });
    const data: RenderRow<{ id: string }> = { kind: "data", rowId: "a", row: { id: "a" } };
    const detail: RenderRow<{ id: string }> = {
      kind: "detail",
      rowId: "a:detail",
      parentRowId: "a",
      row: { id: "a" },
    };
    expect(m.heightOf(data)).toBe(28);
    expect(m.heightOf(detail)).toBe(96);
    rowHeight = 32;
    expect(m.heightOf(data)).toBe(32);
    expect(m.version()).toBe(0);
    expect(m.setMeasured("a:detail", 140)).toBe(true);
    expect(m.setMeasured("a:detail", 140)).toBe(false);
    expect(m.version()).toBe(1);
    expect(m.heightOf(detail)).toBe(140);
    m.deleteMeasured("a:detail");
    m.deleteMeasured("missing");
    expect(m.version()).toBe(2);
    expect(m.heightOf(detail)).toBe(96);
    m.setMeasured("a", 40);
    m.clear();
    m.clear();
    expect(m.version()).toBe(4);
    expect(m.setMeasured("x", Number.NaN)).toBe(false);
  });
});

// Phase v2-02 Step 0 placeholders (allowed by PENDING_TODO_IDS in scripts/lint/check-invariants.ts).
describe("P2 virtualizer (pending)", () => {
  it.todo("T-VZ-06 container resize keeps the anchor");
});
