import { describe, expect, it } from "vitest";
import {
  ariaBandOffset,
  computeAriaColCount,
  computeAriaColIndex,
  computeAriaRowCount,
  computeAriaRowIndex,
  computeAriaSort,
  computeBandRowIndex,
  gridAriaAttrs,
  resolveGridRole,
} from "./aria-attrs";

describe("aria-attrs helpers", () => {
  it("computeAriaRowIndex returns dataIndex + 2 because the header owns row 1", () => {
    expect(computeAriaRowIndex(0)).toBe(2);
    expect(computeAriaRowIndex(42)).toBe(44);
  });

  it("aria-rowcount is -1 while the data size is unknown (INV-18)", () => {
    expect(computeAriaRowCount(undefined)).toBe(-1);
    expect(gridAriaAttrs({ totalCount: undefined, colCount: 3, busy: false })).toEqual({
      "aria-colcount": 3,
      "aria-rowcount": -1,
    });
  });

  it("INV-18 terms h, d, k: row indices per band and the row count", () => {
    const terms = { header: 1, drafts: 2, keepOnTop: 3, after: 1 };
    // header 1..h; drafts h+1..h+d; keep-on-top h+d+1..h+d+k; data h+d+k+1+displayIndex.
    expect(computeBandRowIndex("header", 0, terms)).toBe(1);
    expect(computeBandRowIndex("draft", 0, terms)).toBe(2);
    expect(computeBandRowIndex("draft", 1, terms)).toBe(3);
    expect(computeBandRowIndex("keep-on-top", 0, terms)).toBe(4);
    expect(computeBandRowIndex("keep-on-top", 2, terms)).toBe(6);
    expect(ariaBandOffset(terms)).toBe(6);
    expect(computeAriaRowIndex(0, terms)).toBe(7);
    expect(computeAriaRowIndex(9, terms)).toBe(16);
    // Count: h + d + k + data + rows after the data (pinned-bottom, footer).
    expect(computeAriaRowCount(100, terms)).toBe(107);
    expect(
      gridAriaAttrs({
        totalCount: 100,
        colCount: 3,
        busy: false,
        draftCount: 2,
        pinnedTopCount: 3,
        footerRowCount: 1,
      })["aria-rowcount"],
    ).toBe(107);
    // The number form keeps the old meaning (h = 1, d = 0, k = pinned-top).
    expect(computeAriaRowIndex(0, 2)).toBe(4);
  });

  it("includes the header row in aria-rowcount when totalCount is known", () => {
    expect(computeAriaRowCount(100)).toBe(101);
  });

  it("includes pinned rows in aria-rowcount when totalCount is known", () => {
    expect(computeAriaRowCount(100, 2, 3)).toBe(106);
  });

  it("counts visible start, main, and end columns", () => {
    expect(computeAriaColCount({ start: 2, main: 5, end: 1 })).toBe(8);
  });

  it("computes 1-based aria-colindex across pinned and horizontally-windowed panes", () => {
    const counts = { visibleStartCount: 2, visibleMainCount: 10 };

    expect(computeAriaColIndex({ pane: "start", index: 0, ...counts })).toBe(1);
    expect(
      computeAriaColIndex({
        pane: "main",
        index: 1,
        mainFirstIndex: 4,
        ...counts,
      }),
    ).toBe(8);
    expect(computeAriaColIndex({ pane: "end", index: 0, ...counts })).toBe(13);
  });

  it("emits valid aria-sort values", () => {
    expect(computeAriaSort("asc")).toBe("ascending");
    expect(computeAriaSort("desc")).toBe("descending");
    expect(computeAriaSort(undefined)).toBe("none");
  });

  it("resolves the root role to treegrid only for an expandable row model", () => {
    expect(resolveGridRole({ hasDetailRows: false, grouped: false })).toBe("grid");
    expect(resolveGridRole({ hasDetailRows: true, grouped: false })).toBe("treegrid");
    expect(resolveGridRole({ hasDetailRows: false, grouped: true })).toBe("treegrid");
    expect(resolveGridRole({ hasDetailRows: true, grouped: true })).toBe("treegrid");
  });
});
