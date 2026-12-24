import { describe, expect, it } from "vitest";
import { buildColumnPrefix, computeHorizontalWindow } from "./horizontal-window";

const widths = {
  a: 120,
  b: 120,
  c: 120,
  d: 120,
  e: 120,
  f: 120,
  g: 120,
  h: 120,
  i: 120,
  j: 120,
};
const order = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];

describe("computeHorizontalWindow", () => {
  it("returns the first covering window at scrollLeft=0", () => {
    const win = computeHorizontalWindow({
      prefix: buildColumnPrefix(order, widths),
      scrollLeft: 0,
      containerWidth: 400,
      prefetchColumns: 0,
    });

    expect(win.firstIndex).toBe(0);
    expect(win.lastIndex).toBe(3);
    expect(win.offsets.a).toBe(0);
    expect(win.offsets.d).toBe(360);
  });

  it("scrolls right and clamps prefetch to dataset bounds", () => {
    const win = computeHorizontalWindow({
      prefix: buildColumnPrefix(order, widths),
      scrollLeft: 720,
      containerWidth: 400,
      prefetchColumns: 2,
    });

    expect(win.firstIndex).toBe(4);
    expect(win.lastIndex).toBe(9);
  });

  it("reports the sum of all column widths as totalWidth", () => {
    const win = computeHorizontalWindow({
      prefix: buildColumnPrefix(order, widths),
      scrollLeft: 0,
      containerWidth: 400,
      prefetchColumns: 0,
    });

    expect(win.totalWidth).toBe(1200);
  });

  it("handles an empty main column list", () => {
    const win = computeHorizontalWindow({
      prefix: buildColumnPrefix([], {}),
      scrollLeft: 0,
      containerWidth: 400,
      prefetchColumns: 3,
    });

    expect(win.firstIndex).toBe(0);
    expect(win.lastIndex).toBe(-1);
    expect(win.totalWidth).toBe(0);
  });
});
