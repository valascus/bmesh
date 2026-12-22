/**
 * Which plain-text cells can do without an overflow clip (PF-VS h-scroll).
 *
 * Every clipped cell is one clip node and one paint chunk; with ~1,300 mounted cells, layerizing
 * those chunks was most of each scroll frame. A cell whose text certainly fits paints nothing
 * outside its box, so it carries `data-bmesh-fits` and structural CSS drops its clip. Every other
 * cell keeps the clip: the default is clipped, and any doubt answers "does not fit".
 *
 * The decision is arithmetic: the sum of the character advances (measured once per font on a
 * canvas) plus the cell's padding and border, against the column width and row height the grid
 * already knows. No cell is ever measured. The margin of 15 % + 2 px absorbs kerning, glyph overhang
 * and a bolder row state. Characters outside the Latin and currency ranges, transformed text, small
 * caps, variable-font axes and generated content are never declared to fit.
 *
 * Styles are read once per column, from one cell. A hidden probe cell detects later changes of
 * font, density or padding: its ResizeObserver runs after layout and before paint, so the cells
 * are re-decided in the frame that changed them.
 */

/** Set by the row writer on a host-text cell whose text fits (structural CSS drops its clip). */
export const FITS_ATTR = "data-bmesh-fits";

/** Text of the probe: every printable class of glyph a cell usually holds. */
export const FIT_SAMPLE = "0123456789 AMQWabcdefgimw.,-+()%/€";

const MARGIN = 1.15;
const MARGIN_PX = 2;

/** Printable Latin, general punctuation and currency signs: one glyph per code unit, no overhang. */
const isSimple = (code: number): boolean =>
  (code >= 0x20 && code <= 0x7e) ||
  (code >= 0xa0 && code <= 0x24f && code !== 0xad) ||
  (code >= 0x2010 && code <= 0x2027) ||
  code === 0x202f ||
  (code >= 0x20a0 && code <= 0x20bf) ||
  code === 0x2212;

/** Measures with `font`; undefined when the font string is not usable. */
export interface TextMeasurer {
  measure(font: string, text: string): { width: number; height: number } | undefined;
}

export const createCanvasMeasurer = (): TextMeasurer | undefined => {
  if (typeof document === "undefined") return undefined;
  const context = document.createElement("canvas").getContext?.("2d");
  if (!context) return undefined;
  const UNSET = "1px monospace";
  return {
    measure(font, text) {
      context.font = UNSET;
      context.font = font;
      if (context.font === UNSET) return undefined;
      const metrics = context.measureText(text);
      return {
        width: metrics.width,
        height: metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent,
      };
    },
  };
};

/** Everything about a column's cells that the decision needs, read from one cell. */
interface ColumnMetrics {
  readonly advances: Map<number, number>;
  readonly font: string;
  /** Inline padding and border. */
  readonly inlineBox: number;
  /** Block-start border and padding plus the line. */
  readonly blockExtent: number;
  readonly letterSpacing: number;
  readonly wordSpacing: number;
}

const px = (value: string): number => Number.parseFloat(value) || 0;
/**
 * A computed padding in px. `getComputedStyle(...).padding*` forces a layout; the typed style map
 * answers from the computed style alone. NaN when it is not a plain length.
 */
const paddingOf = (cell: Element, style: CSSStyleDeclaration, side: string): number => {
  if (typeof cell.computedStyleMap !== "function") return px(style.getPropertyValue(side));
  const value = cell.computedStyleMap().get(side);
  return value instanceof CSSUnitValue && value.unit === "px" ? value.value : Number.NaN;
};
const hasContent = (element: Element, pseudo: string): boolean => {
  const { content } = getComputedStyle(element, pseudo);
  return content !== "none" && content !== "normal" && content !== "";
};

export interface CellFitHost {
  /** Reads the styles of columns not seen yet (`CellFit.sample`); writes nothing. */
  sample(): void;
  /** Re-decides every cell. */
  refit(): void;
}

export interface CellFit {
  /** Reads the styles of `columnId` from one of its cells, once. */
  sample(columnId: string, cell: HTMLElement): void;
  /** True only when `text` certainly fits. An unknown column answers false and asks for a `settle`. */
  fits(columnId: string, text: string, width: number | undefined, height: number): boolean;
  register(host: CellFitHost): () => void;
  /**
   * After a commit, before it paints: decides the cells of columns seen for the first time. This is
   * the only decision that reads styles; rows entering later cost arithmetic alone.
   * True when it decided anything.
   */
  settle(): boolean;
  /** Watches the probe cell and font loads. Returns the detach function. */
  observe(probe: HTMLElement): () => void;
}

export const createCellFit = (
  measurer: () => TextMeasurer | undefined = createCanvasMeasurer,
): CellFit => {
  const hosts = new Set<CellFitHost>();
  /** `null`: the column's cells are always clipped. */
  let columns = new Map<string, ColumnMetrics | null>();
  let fonts = new Map<string, Map<number, number>>();
  let measure: TextMeasurer | undefined | null = null;
  let unsettled = false;
  let probe: HTMLElement | undefined;
  let probeWidth = 0;
  /** Rendered width over computed width of the probe text, when the page renders wider. */
  let scale = 1;

  const readMetrics = (cell: HTMLElement, generated = false): ColumnMetrics | null => {
    if (measure === null) measure = measurer();
    if (!measure) return null;
    const style = getComputedStyle(cell);
    const stretch = style.fontStretch;
    if (
      style.textTransform !== "none" ||
      px(style.textIndent) !== 0 ||
      style.fontVariantCaps !== "normal" ||
      (stretch !== "100%" && stretch !== "normal") ||
      style.fontVariationSettings !== "normal" ||
      style.writingMode !== "horizontal-tb" ||
      (!generated && (hasContent(cell, "::before") || hasContent(cell, "::after")))
    ) {
      return null;
    }
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    let advances = fonts.get(font);
    const line = measure.measure(font, "Mg");
    if (line === undefined || !(line.height > 0)) return null;
    if (advances === undefined) {
      advances = new Map();
      // Every digit gets the widest digit's advance: `tabular-nums` does not reach a canvas.
      let digit = 0;
      for (const d of "0123456789") digit = Math.max(digit, measure.measure(font, d)!.width);
      for (const d of "0123456789") advances.set(d.charCodeAt(0), digit);
      fonts.set(font, advances);
    }
    return {
      advances,
      font,
      inlineBox:
        paddingOf(cell, style, "padding-inline-start") +
        paddingOf(cell, style, "padding-inline-end") +
        px(style.borderInlineStartWidth) +
        px(style.borderInlineEndWidth),
      blockExtent:
        px(style.borderBlockStartWidth) +
        paddingOf(cell, style, "padding-block-start") +
        Math.max(px(style.lineHeight), line.height),
      letterSpacing: Math.max(0, px(style.letterSpacing)),
      wordSpacing: Math.max(0, px(style.wordSpacing)),
    };
  };

  /** Width of `text`, or Infinity when a character is outside the supported ranges. */
  const widthOf = (metrics: ColumnMetrics, text: string): number => {
    const { advances, letterSpacing, wordSpacing } = metrics;
    let width = text.length * letterSpacing;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      let advance = advances.get(code);
      if (advance === undefined) {
        advance = isSimple(code)
          ? (measure!.measure(metrics.font, text[i]!)?.width ?? Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY;
        advances.set(code, advance);
      }
      width += code === 0x20 || code === 0xa0 ? advance + wordSpacing : advance;
    }
    return width;
  };

  const readScale = (): number => {
    if (probe === undefined || probeWidth === 0) return 1;
    const metrics = readMetrics(probe, true); // the sample IS generated content
    const model = metrics === null ? 0 : widthOf(metrics, FIT_SAMPLE);
    return model > 0 && Number.isFinite(model) ? Math.max(1, probeWidth / model) : 1;
  };

  const decideAll = (): void => {
    unsettled = false;
    // All reads first, then all writes: at most one style recalculation, no layout.
    for (const host of hosts) host.sample();
    for (const host of hosts) host.refit();
  };

  const redecide = (): void => {
    columns = new Map();
    fonts = new Map();
    scale = readScale();
    decideAll();
  };

  return {
    sample(columnId, cell) {
      if (!columns.has(columnId)) columns.set(columnId, readMetrics(cell));
    },
    fits(columnId, text, width, height) {
      const metrics = columns.get(columnId);
      if (metrics === undefined) {
        unsettled = true;
        return false;
      }
      if (metrics === null || width === undefined) return false;
      // `- 1`: the row's own border line.
      // Written so that NaN (an unknown padding) answers "does not fit".
      if (!(metrics.blockExtent + MARGIN_PX <= height - 1)) return false;
      return widthOf(metrics, text) * scale * MARGIN + MARGIN_PX + metrics.inlineBox <= width;
    },
    register(host) {
      hosts.add(host);
      return () => {
        hosts.delete(host);
      };
    },
    settle() {
      const due = unsettled;
      if (due) decideAll();
      return due;
    },
    observe(element) {
      probe = element;
      const observer =
        typeof ResizeObserver === "undefined"
          ? undefined
          : new ResizeObserver((entries) => {
              const width = entries?.at(-1)?.contentRect.width ?? 0;
              if (width === 0) return; // hidden grid
              const first = probeWidth === 0;
              probeWidth = width;
              // The first size confirms the decision the mount took; any later one is a change.
              if (!first || readScale() !== scale) redecide();
            });
      observer?.observe(element, { box: "border-box" });
      // Subset fonts can load without changing the probe's glyphs.
      const fontSet = element.ownerDocument.fonts as FontFaceSet | undefined;
      fontSet?.addEventListener?.("loadingdone", redecide);
      return () => {
        observer?.disconnect();
        fontSet?.removeEventListener?.("loadingdone", redecide);
        probe = undefined;
        probeWidth = 0;
      };
    },
  };
};
