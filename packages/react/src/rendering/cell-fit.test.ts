// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi } from "@bmesh/core";
import { createHostCellWriter } from "../components/body/row-cells";
import { createCellFit, FITS_ATTR, type TextMeasurer } from "./cell-fit";

/** 10 px per character (12 for a digit "8"), 16 px lines. */
const fake: TextMeasurer = {
  measure: (_font, text) => ({ width: text === "8" ? 12 : text.length * 10, height: 16 }),
};
const STYLE: Record<string, string> = {
  textTransform: "none",
  textIndent: "0px",
  fontVariantCaps: "normal",
  fontStretch: "100%",
  fontVariationSettings: "normal",
  writingMode: "horizontal-tb",
  fontStyle: "normal",
  fontWeight: "400",
  fontSize: "16px",
  fontFamily: "Test",
  borderInlineStartWidth: "0px",
  borderInlineEndWidth: "1px",
  borderBlockStartWidth: "0px",
  lineHeight: "normal",
  letterSpacing: "normal",
  wordSpacing: "0px",
  content: "none",
};
const stubStyle = (overrides: Record<string, string> = {}): void => {
  vi.stubGlobal("getComputedStyle", () => ({
    ...STYLE,
    ...overrides,
    getPropertyValue: () => "4px",
  }));
};
afterEach(() => vi.unstubAllGlobals());

/** Inline box 4 + 4 + 1 px, block extent 4 + 16 px; 15 % + 2 px margin. */
const fitWith = (style: Record<string, string> = {}) => {
  stubStyle(style);
  const fit = createCellFit(() => fake);
  fit.sample("a", document.createElement("div"));
  return (text: string, width: number | undefined, height = 32) =>
    fit.fits("a", text, width, height);
};

describe("createCellFit", () => {
  it("adds padding, border and the safety margin to the character advances", () => {
    const fits = fitWith();
    // 3 characters: 30 * 1.15 + 2 + 9 = 45.5 px.
    expect(fits("abc", 46)).toBe(true);
    expect(fits("abc", 45)).toBe(false);
    expect(fits("", 46)).toBe(true);
  });

  it("gives every digit the widest digit's advance (tabular figures)", () => {
    // 3 digits: 36 * 1.15 + 11 = 52.4 px.
    expect(fitWith()("111", 53)).toBe(true);
    expect(fitWith()("111", 52)).toBe(false);
  });

  it("clips when the line is taller than the row leaves room for", () => {
    expect(fitWith()("abc", 100, 23)).toBe(true);
    expect(fitWith()("abc", 100, 22)).toBe(false);
  });

  it("clips anything it cannot measure safely", () => {
    const fits = fitWith();
    for (const text of ["a\nb", "é\u0301", "日本", "שלום", "👍", "a\u200bb", "soft\u00adhyphen"]) {
      expect(fits(text, 10_000), JSON.stringify(text)).toBe(false);
    }
    expect(fits("€ 1 000,00 café", 400)).toBe(true);
    expect(fits("abc", undefined)).toBe(false);
  });

  it.each([
    { textTransform: "uppercase" },
    { textIndent: "8px" },
    { fontVariantCaps: "small-caps" },
    { fontStretch: "150%" },
    { fontVariationSettings: '"wdth" 150' },
    { writingMode: "vertical-rl" },
    { content: '"$"' },
  ])("never fits a column styled with %o", (style) => {
    expect(fitWith(style)("a", 1_000)).toBe(false);
  });

  it("counts letter spacing", () => {
    expect(fitWith({ letterSpacing: "10px" })("abc", 80)).toBe(true); // 60 * 1.15 + 11 = 80
    expect(fitWith({ letterSpacing: "10px" })("abc", 79)).toBe(false);
  });

  it("without a canvas every cell keeps its clip", () => {
    stubStyle();
    const fit = createCellFit(() => undefined);
    fit.sample("a", document.createElement("div"));
    expect(fit.fits("a", "a", 1_000, 100)).toBe(false);
  });

  it("the row writer decides on mount, on a patch and on a new width; format cells never fit", () => {
    stubStyle();
    let value = "abc";
    const api = {
      getFormattedCellValue: () => value,
      getLastChange: () => undefined,
    } as unknown as GridApi<unknown>;
    const row = document.createElement("div");
    row.setAttribute("data-bmesh-row-id", "r1");
    row.innerHTML =
      '<div data-bmesh-column-id="a" data-bmesh-host-text=""></div>' +
      '<div data-bmesh-column-id="b" data-bmesh-host-text="styled"></div>';
    const [a, b] = [...row.children] as [HTMLElement, HTMLElement];
    const fit = createCellFit(() => fake);
    const writer = createHostCellWriter(api, "r1", row, fit);
    writer.sync({ widths: { a: 100, b: 100 }, height: 32 });
    expect(a.hasAttribute(FITS_ATTR)).toBe(false); // unknown column: clipped
    fit.settle();
    expect(a.hasAttribute(FITS_ATTR)).toBe(true);
    expect(b.hasAttribute(FITS_ATTR)).toBe(false);
    value = "abcdefghijkl";
    writer.update();
    expect(a.hasAttribute(FITS_ATTR)).toBe(false);
    writer.sync({ widths: { a: 200, b: 100 }, height: 32 });
    expect(a.hasAttribute(FITS_ATTR)).toBe(true);
    writer.dispose();
  });
});
