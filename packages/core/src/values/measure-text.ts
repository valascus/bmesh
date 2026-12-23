/** Average glyph width where there is no canvas (px, at 13 px tabular figures). */
const FALLBACK_GLYPH = 7.5;

let context: CanvasRenderingContext2D | null | undefined;

/** @internal The width of a cell text in px, in `13px system-ui`. */
export const measureText = (text: string): number => {
  if (context === undefined) {
    try {
      context = document.createElement("canvas").getContext("2d");
      if (context) context.font = "13px system-ui, sans-serif";
    } catch {
      context = null; // no document, or no canvas
    }
  }
  // A canvas that cannot measure answers 0.
  return context?.measureText(text).width || text.length * FALLBACK_GLYPH;
};
