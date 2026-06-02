import { describe, expect, it } from "vitest";
import { computeChangeDirection, mergeLastChange } from "./last-change";

describe("computeChangeDirection", () => {
  it("returns up when the numeric value increases", () => {
    expect(computeChangeDirection(10, 20)).toBe("up");
  });

  it("returns down when the numeric value decreases", () => {
    expect(computeChangeDirection(20, 10)).toBe("down");
  });

  it("returns neutral when numeric values are equal", () => {
    expect(computeChangeDirection(10, 10)).toBe("neutral");
  });

  it("returns neutral for non-numeric values", () => {
    expect(computeChangeDirection("a", "b")).toBe("neutral");
    expect(computeChangeDirection(null, 5)).toBe("neutral");
    expect(computeChangeDirection(5, undefined)).toBe("neutral");
  });

  it("returns neutral when either side is NaN or non-finite", () => {
    expect(computeChangeDirection(Number.NaN, 5)).toBe("neutral");
    expect(computeChangeDirection(5, Number.POSITIVE_INFINITY)).toBe("neutral");
  });
});

describe("mergeLastChange (coalesced net-change rule)", () => {
  it("seeds from a single patch", () => {
    expect(mergeLastChange(undefined, 10, 20)).toEqual({
      previousValue: 10,
      value: 20,
      direction: "up",
    });
  });

  it("keeps the first previousValue and the last value across a burst", () => {
    // 10 -> 20 -> 30 is a single net "up".
    const first = mergeLastChange(undefined, 10, 20);
    const second = mergeLastChange(first, 20, 30);
    expect(second).toEqual({ previousValue: 10, value: 30, direction: "up" });
  });

  it("returns undefined when the net value is unchanged (10 -> 20 -> 10)", () => {
    const first = mergeLastChange(undefined, 10, 20);
    const second = mergeLastChange(first, 20, 10);
    expect(second).toBeUndefined();
  });

  it("returns undefined when a single patch has equal previous and next values", () => {
    expect(mergeLastChange(undefined, 10, 10)).toBeUndefined();
  });

  it("preserves an existing null previousValue across a burst (null -> 5 -> null)", () => {
    // The burst's earliest previousValue is null. Coalescing must compare the
    // *existing* (null) previousValue against the latest value, not fall through
    // to the new patch's previousValue. null -> 5 -> null is a no-op flash.
    const first = mergeLastChange(undefined, null, 5);
    expect(first).toEqual({ previousValue: null, value: 5, direction: "neutral" });
    const second = mergeLastChange(first, 5, null);
    expect(second).toBeUndefined();
  });

  it("does not fall through to the new patch's previousValue when existing previousValue is null", () => {
    // existing { previousValue: null, value: 5 }, then a patch 5 -> 8.
    // Net change must be null -> 8 (existing's null base preserved), NOT 5 -> 8.
    const first = mergeLastChange(undefined, null, 5);
    const second = mergeLastChange(first, 5, 8);
    expect(second).toEqual({ previousValue: null, value: 8, direction: "neutral" });
  });
});
