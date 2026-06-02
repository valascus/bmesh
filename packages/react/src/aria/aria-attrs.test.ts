import { describe, expect, it } from "vitest";
import {
  computeAriaColIndex,
  computeAriaColCount,
  computeAriaRowCount,
  computeAriaRowIndex,
  computeAriaSort,
  resolveGridRole,
} from "./aria-attrs";

describe("aria-attrs helpers", () => {
  it("computeAriaRowIndex returns dataIndex + 2 because the header owns row 1", () => {
    expect(computeAriaRowIndex(0)).toBe(2);
    expect(computeAriaRowIndex(42)).toBe(44);
  });

  it("omits aria-rowcount when totalCount is unknown", () => {
    expect(computeAriaRowCount(undefined)).toBeUndefined();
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
