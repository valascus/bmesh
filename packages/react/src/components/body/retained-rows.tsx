import type { GridApi, RenderRow } from "@bmesh/core";
import { useGridSelector } from "../../hooks/use-grid-selector";

export interface RetainedRow<TRow = unknown> {
  readonly row: Extract<RenderRow<TRow>, { kind: "data" | "group" | "child" }>;
  /** Absolute display index. */
  readonly index: number;
}

const sameRetained = <TRow,>(
  a: RetainedRow<TRow> | undefined,
  b: RetainedRow<TRow> | undefined,
): boolean => a?.row === b?.row && a?.index === b?.index;

/**
 * The retained slot (INV-12, E-31, RK-5): the focused row (data, group or child) stays mounted while it is
 * outside the virtual window, at its natural offset, so focus and the key handler survive scrolling
 * it away. Its index is looked up on every publication, so it follows the row when groups above it
 * expand, collapse or load. Rows with an open editor join in P12 (INV-20). Row elements are never
 * cached.
 *
 * The caller renders the retained row in the SAME keyed array as the window rows, in the order of the
 * list, so a row that re-enters the window (or leaves it) is the same element and stays where it is in
 * the document: DOM focus is never dropped to `<body>` on the way (INV-12).
 */
export const useRetainedRow = <TRow,>(
  api: GridApi<TRow>,
  windowRowIds: readonly string[],
): RetainedRow<TRow> | undefined =>
  useGridSelector(
    api,
    ({ focusedCell }): RetainedRow<TRow> | undefined => {
      const rowId = focusedCell?.rowId;
      if (rowId === undefined || windowRowIds.includes(rowId)) return undefined;
      const index = api._displayRows().indexOf(rowId);
      if (index === undefined) return undefined;
      const row = api.getRenderRow(rowId);
      return row?.kind === "data" || row?.kind === "group" || row?.kind === "child"
        ? { row, index }
        : undefined;
    },
    sameRetained,
  );

/**
 * Offset of the row at `index` outside the rows `[first, first + count)`, which start at `start` and
 * are `height` px tall. Measured from that window, so tall detail rows in it are counted.
 */
export const offsetOutside = (
  index: number,
  window: { first: number; count: number; start: number; height: number },
  rowHeight: number,
): number => {
  const local = index - window.first;
  return (
    window.start +
    (local < 0 ? local * rowHeight : window.height + (local - window.count) * rowHeight)
  );
};
