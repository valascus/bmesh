import { useMemo } from "react";
import {
  isRowSelected,
  type ColumnLayoutState,
  type GridApi,
  type GridSnapshot,
  type NormalizedColumn,
} from "@bmesh/core";
import { useGridSelector } from "../hooks/use-grid-selector";

/**
 * Per-row interaction state (selection, focus, range spans) delivered without re-rendering other
 * rows (master plan D-5 / INV-9). Every mounted row subscribes to the grid store with a selector
 * that returns a primitive key for that row only; a selection, focus or range change re-renders
 * exactly the rows whose key changed. Select-all and all-matching are correct by construction (each
 * row asks "am I selected?"), with no diff bookkeeping.
 */

interface RangeSpan {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
}

interface RangeModel {
  rowIndexById: ReadonlyMap<string, number>;
  spans: readonly RangeSpan[];
}

const visibleIdsByLayout = new WeakMap<object, readonly string[]>();

/** Visible column ids in pane order (start, main, end), memoised per layout object. */
export const visibleColumnIdsOf = <TRow>(layout: ColumnLayoutState<TRow>): readonly string[] => {
  let ids = visibleIdsByLayout.get(layout);
  if (!ids) {
    const toId = (column: NormalizedColumn<TRow>) => column.id;
    ids = [
      ...layout.visibleStart.map(toId),
      ...layout.visibleMain.map(toId),
      ...layout.visibleEnd.map(toId),
    ];
    visibleIdsByLayout.set(layout, ids);
  }
  return ids;
};

const rangeModels = new WeakMap<object, RangeModel | null>();

const rangeModelOf = <TRow>(snapshot: GridSnapshot<TRow>): RangeModel | null => {
  const selection = snapshot.selection;
  if (selection.kind !== "explicit" || !selection.ranges || selection.ranges.length === 0) {
    return null;
  }
  const cached = rangeModels.get(snapshot);
  if (cached !== undefined) return cached;
  const rowIds = snapshot.rowIdByIndex;
  const columnIds = visibleColumnIdsOf(snapshot.columnLayout);
  const rowIndexById = new Map(rowIds.map((rowId, index) => [rowId, index] as const));
  const columnIndexById = new Map(columnIds.map((columnId, index) => [columnId, index] as const));
  const spans: RangeSpan[] = [];
  for (const range of selection.ranges) {
    const anchorRow = rowIndexById.get(range.anchor.rowId);
    const focusRow = rowIndexById.get(range.focus.rowId);
    const anchorColumn = columnIndexById.get(range.anchor.columnId);
    const focusColumn = columnIndexById.get(range.focus.columnId);
    if (
      anchorRow === undefined ||
      focusRow === undefined ||
      anchorColumn === undefined ||
      focusColumn === undefined
    ) {
      continue;
    }
    spans.push({
      rowStart: Math.min(anchorRow, focusRow),
      rowEnd: Math.max(anchorRow, focusRow),
      colStart: Math.min(anchorColumn, focusColumn),
      colEnd: Math.max(anchorColumn, focusColumn),
    });
  }
  const model = spans.length > 0 ? { rowIndexById, spans } : null;
  rangeModels.set(snapshot, model);
  return model;
};

const SEP = "\u0001";

/** A primitive that changes only when this row's selection, focus or range coverage changes. */
export const rowInteractionKey = <TRow>(snapshot: GridSnapshot<TRow>, rowId: string): string => {
  const selected = isRowSelected(snapshot.selection, rowId) ? "1" : "0";
  const focused = snapshot.focusedCell?.rowId === rowId ? snapshot.focusedCell.columnId : "";
  let spans = "";
  const model = rangeModelOf(snapshot);
  if (model) {
    const rowIndex = model.rowIndexById.get(rowId);
    if (rowIndex !== undefined) {
      for (const span of model.spans) {
        if (rowIndex >= span.rowStart && rowIndex <= span.rowEnd) {
          spans += `${span.colStart}-${span.colEnd},`;
        }
      }
    }
  }
  return `${selected}${SEP}${focused}${SEP}${spans}`;
};

export interface RowInteractionState {
  selected: boolean;
  /** Column id of the focused cell when it is in this row. */
  focusedColumnId: string | undefined;
  /** Inclusive visible-column index spans covered by a range selection in this row. */
  rangeSpans: readonly (readonly [number, number])[];
}

const parseKey = (key: string): RowInteractionState => {
  const [selected = "0", focused = "", spans = ""] = key.split(SEP);
  return {
    selected: selected === "1",
    focusedColumnId: focused === "" ? undefined : focused,
    rangeSpans:
      spans === ""
        ? []
        : spans
            .slice(0, -1)
            .split(",")
            .map((span) => {
              const [start = "0", end = "0"] = span.split("-");
              return [Number(start), Number(end)] as const;
            }),
  };
};

export const isColumnInRange = (state: RowInteractionState, visibleColumnIndex: number): boolean =>
  state.rangeSpans.some(([start, end]) => visibleColumnIndex >= start && visibleColumnIndex <= end);

export const useRowInteractionState = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
): RowInteractionState => {
  const key = useGridSelector(api, (snapshot) => rowInteractionKey(snapshot, rowId));
  return useMemo(() => parseKey(key), [key]);
};
