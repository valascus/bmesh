import type { RenderRow } from "@bmesh/core";
import type { InternalGridApi } from "@bmesh/core/internal";
import { useGridSelector } from "../../hooks/use-grid-selector";

type RetainableRow<TRow> = Extract<RenderRow<TRow>, { kind: "data" | "group" | "child" }>;

export const canRetain = <TRow,>(row: RenderRow<TRow> | undefined): row is RetainableRow<TRow> =>
  row?.kind === "data" || row?.kind === "group" || row?.kind === "child";

export interface RetainedRow<TRow = unknown> {
  readonly row: RetainableRow<TRow>;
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
  api: InternalGridApi<TRow>,
  windowRowIds: readonly string[],
): RetainedRow<TRow> | undefined =>
  useGridSelector(
    api,
    ({ focusedCell }): RetainedRow<TRow> | undefined => {
      const rowId = focusedCell?.rowId;
      if (rowId === undefined || windowRowIds.includes(rowId)) return undefined;
      const index = api._displayRows().indexOf(rowId);
      const row = api.getRenderRow(rowId);
      return index !== undefined && canRetain(row) ? { row, index } : undefined;
    },
    sameRetained,
  );

/**
 * Offset of a row outside the `count` rows of the window, which start at `start` and are `height` px tall.
 * `local`: its index, counted from the first of them. Measured from that window, so tall detail rows in it
 * are counted.
 */
export const offsetOutside = (
  local: number,
  count: number,
  start: number,
  height: number,
  rowHeight: number,
): number => start + (local < 0 ? local * rowHeight : height + (local - count) * rowHeight);
