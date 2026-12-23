/**
 * `"auto"` column widths (R-APP-41): measured once from the header and the first rows, then kept for
 * as long as the adapter stays. The state and the view keep saying `"auto"` until somebody resizes.
 */
import type { AutoWidths } from "../grid/internal/seams";
import { measureText } from "../values/measure-text";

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

export const createAutoWidths = <TRow>(
  deps: AutoWidthDeps<TRow>,
  { min = 40, max = 1000, measure = measureText }: AutoWidthOptions = {},
): AutoWidths => {
  let widths = new Map<string, number>();
  let source: unknown;
  let stopWaiting: (() => void) | undefined;

  const wait = (): void => {
    stopWaiting ??= deps.onPublished(() => {
      if (deps.rows().length === 0) return;
      stopWaiting?.();
      stopWaiting = undefined;
      widths = new Map(widths); // a layout without them was made already
      deps.relayout();
    });
  };

  const epoch = (): unknown => {
    if (source !== deps.source()) {
      source = deps.source();
      widths = new Map();
    }
    return widths;
  };

  const width = (columnId: string): number | undefined => {
    epoch();
    const known = widths.get(columnId);
    if (known !== undefined) return known;
    const rows = deps.rows().slice(0, MAX_ROWS);
    if (rows.length === 0) {
      wait();
      return undefined;
    }
    const texts = new Set(
      rows.map((row) => {
        try {
          return deps.format(row, columnId);
        } catch {
          return ""; // the cell says so when it is drawn; a view is applied all the same
        }
      }),
    );
    const widest = Math.max(
      measure(deps.header(columnId)) + HEADER_EXTRA,
      ...[...texts].map((text) => measure(text) + CELL_EXTRA),
    );
    const fit = Math.min(max, Math.max(min, Math.ceil(widest)));
    widths.set(columnId, fit);
    return fit;
  };
  return { width, epoch };
};
