import { describe, expect, it } from "vitest";
import {
  ariaBandOffset,
  ariaRowsOf,
  computeAriaColCount,
  computeAriaRowIndex,
  computeAriaSort,
  computeBandRowIndex,
  resolveGridRole,
} from "./aria-attrs";

describe("aria-attrs helpers", () => {
  it("computeAriaRowIndex returns dataIndex + 2 because the header owns row 1", () => {
    expect(computeAriaRowIndex(0)).toBe(2);
    expect(computeAriaRowIndex(42)).toBe(44);
  });

  const rowsOf = (
    totalCount: number | undefined,
    o: { precision?: string; grouped?: number; lines?: number; top?: number; bottom?: number } = {},
  ) =>
    ariaRowsOf({
      getCapabilities: () => ({ totalCount: o.precision ?? "exact" }),
      getState: () => ({ groupBy: o.grouped === undefined ? [] : [{ field: "a" }] }),
      _groupedRowCount: () => o.grouped,
      _childRowCount: () => o.lines,
    } as never)({
      ...(totalCount === undefined ? {} : { totalCount }),
      pinnedTop: Array.from({ length: o.top ?? 0 }),
      pinnedBottom: Array.from({ length: o.bottom ?? 0 }),
    });

  it("aria-rowcount is -1 while the data size is unknown (INV-18), or an estimate (E-23)", () => {
    expect(rowsOf(undefined)).toBe(-1);
    expect(rowsOf(100, { precision: "approximate" })).toBe(-1);
    expect(rowsOf(100, { lines: -1 })).toBe(-1);
    expect(rowsOf(100, { grouped: -1 })).toBe(-1);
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
    // The number form keeps the old meaning (h = 1, d = 0, k = pinned-top).
    expect(computeAriaRowIndex(0, 2)).toBe(4);
  });

  it("aria-rowcount has the header, the pinned rows and the lines; a grouped view its own rows", () => {
    expect(rowsOf(100)).toBe(101);
    expect(rowsOf(100, { top: 2, bottom: 3 })).toBe(106);
    expect(rowsOf(100, { lines: 4 })).toBe(105);
    expect(rowsOf(100, { grouped: 7 })).toBe(8);
  });

  it("counts visible start, main, and end columns", () => {
    expect(computeAriaColCount({ start: 2, main: 5, end: 1 })).toBe(8);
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
