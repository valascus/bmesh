import { useLayoutEffect } from "react";
import type { GridApi, GridSnapshot } from "@bmesh/core";
import { computeAriaRowIndex } from "../../aria/aria-attrs";
import { useSnapshotSelector } from "../../hooks/use-grid-selector";
import { focusedRowIndexOf } from "../../interactions/focus-controller";
import type { RowRegistration } from "./virtual-row";

export interface RetainedRow {
  readonly rowId: string;
  readonly index: number;
}

const sameRetained = (a: RetainedRow | undefined, b: RetainedRow | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.rowId === b.rowId && a.index === b.index);

/**
 * The retained slot (INV-12, E-31, RK-5): the focused row stays mounted while it is outside the
 * virtual window, at its natural offset, so focus and the key handler survive scrolling it away.
 * Rows with an open editor join in P12 (INV-20). Row elements are never cached.
 *
 * The caller renders the retained row in the SAME keyed array as the window rows, so a row that
 * re-enters the window (or leaves it) is the same element: React moves it by key instead of
 * unmounting it, and DOM focus is never dropped to `<body>` on the way (INV-12).
 */
export const useRetainedRow = <TRow,>(
  api: GridApi<TRow>,
  windowRowIds: readonly string[],
  rowRegistry: ReadonlyMap<string, RowRegistration>,
  pinnedTopCount: number,
): RetainedRow | undefined => {
  const retained = useSnapshotSelector(
    api,
    (snapshot: GridSnapshot<TRow>): RetainedRow | undefined => {
      const rowId = snapshot.focusedCell?.rowId;
      if (rowId === undefined || windowRowIds.includes(rowId)) return undefined;
      const index = snapshot.rowIdByIndex.indexOf(rowId);
      if (index !== -1) return { rowId, index };
      // Left the loaded window (a far scroll): keep it at its last known absolute index while its
      // data is still cached (P2 stream (c) hook point; INV-12, E-31).
      const remembered = focusedRowIndexOf(api, rowId);
      return remembered === undefined || api.getRow(rowId) === undefined
        ? undefined
        : { rowId, index: remembered };
    },
    sameRetained,
  );
  // The retained row is outside the structure, so its aria comes from here (after the row's own
  // layout effect registered it).
  useLayoutEffect(() => {
    if (retained === undefined) return;
    rowRegistry.get(retained.rowId)?.aria({
      rowIndex: computeAriaRowIndex(retained.index, pinnedTopCount),
      displayIndex: retained.index,
    });
  }, [rowRegistry, retained, pinnedTopCount]);
  return retained;
};
