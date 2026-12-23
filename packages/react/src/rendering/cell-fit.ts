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
 * Styles are read once per column and pane, from one cell. Hidden probe cells, one per column in an
 * even and in an odd row, carry the same classes and attributes as the real ones, so any rule that
 * changes the text of a column (theme, density, a late font, app CSS) changes their size. Their
 * ResizeObserver runs after layout and before paint: the cells are re-decided in the frame that
 * changed them. A probe that renders larger than the arithmetic says enlarges the estimate.
 *
 * The columns are known before the first rows. Their probes are made then, from the cells that a row
 * would hold, and the styles are read from those: the first rows are written once, with their answer
 * (PF-MOUNT). A rule can match a real row and not its probe, so the same observer reads the first real
 * cell of such a column too, before the paint.
 */

/** Set by the row writer on a host-text cell whose text fits (structural CSS drops its clip). */
export const FITS_ATTR = "data-bmesh-fits";

/** Text of the probe: every printable class of glyph a cell usually holds. */
export const FIT_SAMPLE = "0123456789 AMQWabcdefgimw.,-+()%/€";

const SAMPLE_ATTR = "data-bmesh-fit-sample";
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
  inlineBox: number;
  /** Block-start border and padding plus the line. */
  blockExtent: number;
  /** Rendered over computed text width, when a probe renders wider (e.g. a minimum font size). */
  scale: number;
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

/** Identifies cells that share their styles: a column looks different in a pinned pane. */
export const fitKeyOf = (columnId: string, side: string | undefined): string =>
  `${side} ${columnId}`;

export interface CellFit {
  /**
   * True only when `text` certainly fits; undefined when the column of `key` (`fitKeyOf`) is not known.
   * `cell` holds the text: `settle` reads the column from it. A model of the cells, which is never in the
   * document itself, is read through its probe.
   */
  fits(
    key: string,
    text: string,
    width: number | undefined,
    height: number,
    cell: HTMLElement,
    isModel?: boolean,
  ): boolean | undefined;
  /**
   * False once the probes show that no rule enlarges the text of selected rows. Until then, and
   * whenever such a rule exists, the row composer asks for the clip of the rows it selects.
   */
  clipsSelection(): boolean;
  /** `refit` decides every cell of a row again. It writes nothing for a column that is not known. */
  register(refit: () => void): () => void;
  /**
   * After a commit, before it paints: reads the columns seen for the first time, and decides. This is
   * the only decision that reads styles; rows entering later cost arithmetic alone.
   * True when it decided anything.
   */
  settle(): boolean;
  /** Puts the probe cells in `container` and watches them and font loads. Returns the detach. */
  observe(container: HTMLElement): () => void;
}

/** What a probe cell measured: its text, its inline padding and border, its text's lower edge. */
type ProbeSize = readonly [text: number, inlineBox: number, blockExtent: number];

/** Attributes of a real cell that its probe must not carry. */
const NOT_ON_PROBE = ["style", "tabindex", "aria-selected", "data-bmesh-host-text", FITS_ATTR];

const box = (className: string, ...children: Element[]): Element => {
  const element = document.createElement("div");
  element.className = className;
  element.append(...children);
  return element;
};

export const createCellFit = (
  measurer: () => TextMeasurer | undefined = createCanvasMeasurer,
): CellFit => {
  /** The `refit` of every row. */
  const rows = new Set<() => void>();
  /** `null`: the column's cells are always clipped. */
  let columns = new Map<string, ColumnMetrics | null>();
  let fonts = new Map<string, Map<number, number>>();
  let measure: TextMeasurer | undefined | null = null;
  /** A cell of every column that was asked for and is not known: a real one, or a model of it. */
  const asked = new Map<string, HTMLElement>();
  let container: HTMLElement | undefined;
  let observer: ResizeObserver | undefined;
  const probes = new Map<string, HTMLElement[]>();
  /** Keys that only their probe was read for, until the first real cell comes. */
  const unproven = new Set<string>();
  /** Those cells, until they have a layout. */
  const proofs = new Map<Element, string>();
  let sizes = new WeakMap<Element, ProbeSize>();
  let clipsSelection = true;

  const readMetrics = (cell: HTMLElement): ColumnMetrics | null => {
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
      // The text of a probe is its `::before`.
      (!cell.hasAttribute(SAMPLE_ATTR) && hasContent(cell, "::before")) ||
      hasContent(cell, "::after")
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
      scale: 1,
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

  /** Applies what the probes of `key` measured. True when it asks for more room than before. */
  const refine = (key: string): boolean => {
    const metrics = columns.get(key);
    if (!metrics) return false;
    let grew = false;
    // The selected ones answer `clipsSelection` instead.
    for (const probe of probes.get(key)?.slice(0, 2) ?? []) {
      const size = sizes.get(probe);
      if (size === undefined) continue;
      const [text, inlineBox, blockExtent] = size;
      const scale = text / widthOf(metrics, FIT_SAMPLE);
      // Half a pixel is rounding: the margin covers it.
      if (
        scale > metrics.scale ||
        inlineBox > metrics.inlineBox + 0.5 ||
        blockExtent > metrics.blockExtent + 0.5
      ) {
        grew = true;
        metrics.scale = Math.max(scale, metrics.scale);
        metrics.inlineBox = Math.max(inlineBox, metrics.inlineBox);
        metrics.blockExtent = Math.max(blockExtent, metrics.blockExtent);
      }
    }
    return grew;
  };

  /** Copies a cell into every probe row (even, odd, and both selected), under the same pane. */
  const addProbes = (): void => {
    if (container === undefined || observer === undefined) return;
    if (container.firstChild === null) {
      for (const className of ["bmesh-row", "bmesh-row bmesh-row-selected"]) {
        for (const parity of ["even", "odd"]) {
          // The panes of a real row (virtual-row.tsx).
          const row = box(
            className,
            box("bmesh-pane bmesh-pane-start"),
            box("bmesh-row-main", box("bmesh-row-inner")),
            box("bmesh-pane bmesh-pane-end"),
          );
          row.setAttribute("data-bmesh-row-parity", parity);
          if (className !== "bmesh-row") row.setAttribute("aria-selected", "true");
          container.append(row);
        }
      }
    }
    for (const [key, cell] of asked) {
      if (probes.has(key)) continue;
      const [side] = key.split(" ");
      const pane = side === "main" ? ".bmesh-row-inner" : `.bmesh-pane-${side}`;
      const cells: HTMLElement[] = [];
      for (const row of container.children) {
        const probe = cell.cloneNode(false) as HTMLElement;
        for (const name of NOT_ON_PROBE) probe.removeAttribute(name);
        probe.className = "bmesh-cell";
        probe.setAttribute(SAMPLE_ATTR, FIT_SAMPLE);
        row.querySelector(pane)!.append(probe);
        observer.observe(probe, { box: "border-box" });
        cells.push(probe);
      }
      probes.set(key, cells);
    }
  };

  const refitAll = (): void => {
    for (const refit of rows) refit();
  };

  const decideAll = (): void => {
    addProbes();
    // All reads first, then all writes: at most one style recalculation, no layout.
    for (const [key, cell] of asked) {
      const probe = cell.isConnected ? undefined : probes.get(key)?.[0];
      if (probe) unproven.add(key);
      columns.set(key, readMetrics(probe ?? cell));
      refine(key);
    }
    asked.clear();
    refitAll();
  };

  /** The rows ask for all their columns again. */
  const forget = (): void => {
    columns = new Map();
    fonts = new Map();
    refitAll();
  };
  const onFont = (): void => {
    forget();
    decideAll();
  };

  /** True unless the selected probe is known to need no more room than the plain one. */
  const enlarges = (selected: Element, plain: Element): boolean => {
    const before = sizes.get(plain);
    return !sizes.get(selected)?.every((size, i) => size <= (before?.[i] ?? 0) + 0.5);
  };

  const onResize = (entries: readonly ResizeObserverEntry[] | undefined): void => {
    let changed = false;
    /** A real cell is not as its probe had told. */
    let differs = false;
    for (const { target, contentRect, borderBoxSize } of entries ?? []) {
      if (contentRect.width === 0) continue; // hidden grid
      const key = proofs.get(target);
      if (key !== undefined) {
        proofs.delete(target);
        observer!.unobserve(target);
        const told = JSON.stringify(columns.get(key));
        columns.set(key, readMetrics(target as HTMLElement));
        refine(key);
        differs ||= JSON.stringify(columns.get(key)) !== told;
        continue;
      }
      changed ||= sizes.has(target);
      sizes.set(target, [
        contentRect.width,
        (borderBoxSize[0]?.inlineSize ?? 0) - contentRect.width,
        contentRect.bottom,
      ]);
    }
    // Before the rest: what follows may write, and a new style is read first.
    if (changed) forget();
    clipsSelection = [...probes.values()].some(
      (cells) => enlarges(cells[2]!, cells[0]!) || enlarges(cells[3]!, cells[1]!),
    );
    // First sizes only refine the decision the mount took; any later one is a change of style.
    if (changed) decideAll();
    else if ([...probes.keys()].filter(refine).length > 0 || differs || clipsSelection) refitAll();
  };

  return {
    fits(key, text, width, height, cell, isModel) {
      const metrics = columns.get(key);
      if (metrics === undefined) {
        asked.set(key, cell);
        return undefined;
      }
      if (!isModel && unproven.delete(key)) {
        proofs.set(cell, key);
        observer?.observe(cell);
      }
      if (metrics === null || width === undefined) return false;
      const { inlineBox, blockExtent, scale } = metrics;
      // `- 1`: the row's own border line.
      // Written so that NaN (an unknown padding) answers "does not fit".
      if (!(blockExtent + MARGIN_PX <= height - 1)) return false;
      return widthOf(metrics, text) * scale * MARGIN + MARGIN_PX + inlineBox <= width;
    },
    clipsSelection: () => clipsSelection,
    register(refit) {
      rows.add(refit);
      return () => {
        rows.delete(refit);
      };
    },
    settle() {
      const due = asked.size > 0;
      if (due) decideAll();
      return due;
    },
    observe(element) {
      container = element;
      if (typeof ResizeObserver !== "undefined") observer = new ResizeObserver(onResize);
      // Subset fonts can load without changing the probes' glyphs.
      const fontSet = element.ownerDocument.fonts as FontFaceSet | undefined;
      fontSet?.addEventListener?.("loadingdone", onFont);
      forget();
      return () => {
        observer?.disconnect();
        fontSet?.removeEventListener?.("loadingdone", onFont);
        element.textContent = "";
        container = observer = undefined;
        probes.clear();
        proofs.clear();
        sizes = new WeakMap();
      };
    },
  };
};
