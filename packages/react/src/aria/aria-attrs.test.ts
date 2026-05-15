import { describe, expect, it } from "vitest";
import {
  computeAriaColCount,
  computeAriaRowCount,
  computeAriaRowIndex,
  computeAriaSort,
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

  it("counts visible start, main, and end columns", () => {
    expect(computeAriaColCount({ start: 2, main: 5, end: 1 })).toBe(8);
  });

  it("emits valid aria-sort values", () => {
    expect(computeAriaSort("asc")).toBe("ascending");
    expect(computeAriaSort("desc")).toBe("descending");
    expect(computeAriaSort(undefined)).toBe("none");
  });
});
