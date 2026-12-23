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
  const cell = document.createElement("div");
  fit.fits("a", "", 0, 0, cell);
  fit.settle();
  return (text: string, width: number | undefined, height = 32) =>
    fit.fits("a", text, width, height, cell);
};

describe("columns that are read before the first rows (T-CF-12)", () => {
  /** A fit that has read `keys` from their probes, and a real cell. */
  const prepared = (...keys: string[]) => {
    let deliver: ((entries: unknown[]) => void) | undefined;
    const observed = new Set<Element>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: unknown[]) => void) {
          deliver = callback;
        }
        observe = (element: Element) => observed.add(element);
        unobserve = (element: Element) => observed.delete(element);
        disconnect = () => observed.clear();
      },
    );
    stubStyle();
    const fit = createCellFit(() => fake);
    const container = document.createElement("div");
    const cell = document.createElement("div");
    document.body.replaceChildren(container, cell);
    fit.observe(container);
    for (const key of keys) fit.fits(key, "", 200, 32, document.createElement("div"), true);
    expect(fit.settle()).toBe(true);
    const refit = vi.fn();
    fit.register(refit);
    const resize = () =>
      deliver!([{ target: cell, contentRect: { width: 1, bottom: 1 }, borderBoxSize: [] }]);
    return { fit, cell, refit, observed, resize };
  };

  it("know their answer, and one real cell is read after its layout", () => {
    const { fit, cell, refit, observed, resize } = prepared("main a");
    // The template of the rows asks too: it is no real cell.
    const model = document.createElement("div");
    expect(fit.fits("main a", "", 46, 32, model, true)).toBe(true);
    expect(observed.has(model)).toBe(false);
    expect(fit.fits("main a", "abc", 46, 32, cell)).toBe(true);
    expect(fit.settle()).toBe(false);
    expect(observed.has(cell)).toBe(true);
    // An app rule that matches real rows only.
    stubStyle({ letterSpacing: "5px" });
    resize();
    expect(refit).toHaveBeenCalledTimes(1);
    expect(fit.fits("main a", "abc", 46, 32, cell)).toBe(false);
    expect(observed.has(cell)).toBe(false);
  });

  it("without a cell in the first rows cost later commits nothing, and are read when one comes", () => {
    const { fit, cell, refit, observed } = prepared("main a", "main later");
    fit.fits("main a", "abc", 46, 32, cell);
    expect(fit.settle()).toBe(false);
    expect(refit).not.toHaveBeenCalled();
    const later = document.createElement("div");
    fit.fits("main later", "abc", 46, 32, later);
    expect(observed.has(later)).toBe(true);
  });
});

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
    const cell = document.createElement("div");
    fit.fits("a", "", 0, 0, cell);
    fit.settle();
    expect(fit.fits("a", "a", 1_000, 100, cell)).toBe(false);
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
