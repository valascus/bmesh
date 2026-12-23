/**
 * `"auto"` column widths (R-APP-41): measured once from the header and the first rows, then kept for
 * as long as the adapter stays. The state and the view keep saying `"auto"` until somebody resizes.
 */
export interface AutoWidthOptions {
  /** The narrowest and widest a measured column gets, in px. Default 40 and 1000. */
  readonly min?: number;
  readonly max?: number;
  /**
   * The width of a text in px, for a grid with a font of its own. Default: a canvas with
   * `13px system-ui`, or 7.5 px per character where there is none.
   */
  readonly measure?: (text: string) => number;
}

/** Inline padding of a cell; a header also has room for its sort arrow. */
const CELL_EXTRA = 24;
const HEADER_EXTRA = 44;
const MAX_ROWS = 100;
const GLYPH = 7.5;

const canvasMeasure = (): ((text: string) => number) => {
  const context =
    typeof document === "undefined"
      ? null
      : (document.createElement("canvas").getContext?.("2d") ?? null);
  if (context) context.font = "13px system-ui, sans-serif";
  // A canvas that cannot measure answers 0.
  return (text) => context?.measureText(text).width || text.length * GLYPH;
};

export interface AutoWidthDeps<TRow> {
  /** The widths belong to its data. */
  source(): unknown;
  rows(): readonly TRow[];
  header(columnId: string): string;
  format(row: TRow, columnId: string): string;
  /** Rows may have come: asked for while a width waits for them. */
  onPublished(listener: () => void): () => void;
  /** The widths that waited are known. */
  relayout(): void;
}

/** The width of an `"auto"` column; undefined until there is a row. */
export const createAutoWidths = <TRow>(
  deps: AutoWidthDeps<TRow>,
  { min = 40, max = 1000, measure }: AutoWidthOptions = {},
): ((columnId: string) => number | undefined) => {
  const widths = new Map<string, number>();
  let textWidth = measure;
  let source: unknown;
  let stopWaiting: (() => void) | undefined;

  const wait = (): void => {
    stopWaiting ??= deps.onPublished(() => {
      if (deps.rows().length === 0) return;
      stopWaiting?.();
      stopWaiting = undefined;
      deps.relayout();
    });
  };

  return (columnId) => {
    if (source !== deps.source()) {
      source = deps.source();
      widths.clear();
    }
    const known = widths.get(columnId);
    if (known !== undefined) return known;
    const rows = deps.rows().slice(0, MAX_ROWS);
    if (rows.length === 0) {
      wait();
      return undefined;
    }
    const widthOf = (textWidth ??= canvasMeasure());
    const texts = new Set(rows.map((row) => deps.format(row, columnId)));
    const widest = Math.max(
      widthOf(deps.header(columnId)) + HEADER_EXTRA,
      ...[...texts].map((text) => widthOf(text) + CELL_EXTRA),
    );
    const width = Math.min(max, Math.max(min, Math.ceil(widest)));
    widths.set(columnId, width);
    return width;
  };
};
