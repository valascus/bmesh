import { describe, expect, it } from "vitest";
import { computeVisibleRange } from "./viewport";

describe("computeVisibleRange", () => {
  it("returns the first window when scrollTop is 0", () => {
    const range = computeVisibleRange(
      { scrollTop: 0, containerHeight: 320, rowHeight: 32 },
      { totalRows: 1_000, prefetchRows: 0 },
    );
    expect(range.firstIndex).toBe(0);
    expect(range.lastIndex).toBe(9);
  });

  it("includes prefetch margin above and below", () => {
    const range = computeVisibleRange(
      { scrollTop: 32 * 100, containerHeight: 320, rowHeight: 32 },
      { totalRows: 1_000, prefetchRows: 5 },
    );
    expect(range.firstIndex).toBe(95);
    expect(range.lastIndex).toBe(114);
  });

  it("clamps to dataset bounds", () => {
    const range = computeVisibleRange(
      { scrollTop: 32 * 995, containerHeight: 320, rowHeight: 32 },
      { totalRows: 1_000, prefetchRows: 50 },
    );
    expect(range.firstIndex).toBeGreaterThanOrEqual(0);
    expect(range.lastIndex).toBeLessThanOrEqual(999);
  });

  it("clamps firstVisibleIndex when scrollTop is beyond the known loaded extent", () => {
    const range = computeVisibleRange(
      { scrollTop: 32 * 5_000, containerHeight: 320, rowHeight: 32 },
      { totalRows: 50, prefetchRows: 0 },
    );
    expect(range.firstVisibleIndex).toBe(49);
    expect(range.lastVisibleIndex).toBe(49);
    expect(range.firstIndex).toBe(49);
    expect(range.lastIndex).toBe(49);
  });

  it("returns sentinel range when totalRows is 0", () => {
    const range = computeVisibleRange(
      { scrollTop: 0, containerHeight: 320, rowHeight: 32 },
      { totalRows: 0, prefetchRows: 0 },
    );
    expect(range.firstIndex).toBe(0);
    expect(range.lastIndex).toBe(-1);
    expect(range.firstVisibleIndex).toBe(0);
    expect(range.lastVisibleIndex).toBe(-1);
  });
});
