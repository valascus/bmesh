import { memo, useContext, useLayoutEffect } from "react";
import type { GridApi, GridSnapshot } from "@bmesh/core";
import { computeAriaRowIndex } from "../../aria/aria-attrs";
import { useSnapshotSelector } from "../../hooks/use-grid-selector";
import { focusedRowIndexOf } from "../../interactions/focus-controller";
import { BodyContext, VirtualRow } from "./virtual-row";

export interface RetainedRowsProps<TRow> {
  api: GridApi<TRow>;
  windowRowIds: readonly string[];
  rowHeight: number;
  columnLayoutVersion: number;
  columnWindow: readonly [number, number];
  pinnedTopCount: number;
}

interface Retained {
  readonly rowId: string;
  readonly index: number;
}

const sameRetained = (a: Retained | undefined, b: Retained | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.rowId === b.rowId && a.index === b.index);

/**
 * The retained slot (INV-12, E-31, RK-5): the focused row stays mounted while it is outside the
 * virtual window, at its natural offset, so focus and the key handler survive scrolling it away.
 * Rows with an open editor join in P12 (INV-20). Row elements are never cached: a row that
 * re-enters the window is the window's row again (same key, React moves it).
 */
const RetainedRowsImpl = <TRow,>({
  api,
  windowRowIds,
  rowHeight,
  columnLayoutVersion,
  columnWindow,
  pinnedTopCount,
}: RetainedRowsProps<TRow>) => {
  const retained = useSnapshotSelector(
    api,
    (snapshot: GridSnapshot<TRow>): Retained | undefined => {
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
  const ctx = useContext(BodyContext);
  // The retained row is outside the structure, so its aria comes from here (after the row's own
  // layout effect registered it).
  useLayoutEffect(() => {
    if (retained === undefined) return;
    ctx?.rowRegistry.get(retained.rowId)?.aria({
      rowIndex: computeAriaRowIndex(retained.index, pinnedTopCount),
      displayIndex: retained.index,
    });
  }, [ctx, retained, pinnedTopCount]);
  if (retained === undefined) return null;
  return (
    <VirtualRow
      key={retained.rowId}
      rowId={retained.rowId}
      top={retained.index * rowHeight}
      height={rowHeight}
      columnLayoutVersion={columnLayoutVersion}
      columnWindow={columnWindow}
    />
  );
};

(RetainedRowsImpl as { displayName?: string }).displayName = "RetainedRows";
export const RetainedRows = memo(RetainedRowsImpl) as typeof RetainedRowsImpl;
