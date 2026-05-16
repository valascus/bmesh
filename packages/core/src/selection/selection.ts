import type { Query } from "../adapter/query";

export interface CellRef {
  rowId: string;
  columnId: string;
}

export interface RangeSelection {
  anchor: CellRef;
  focus: CellRef;
}

export type Selection<TRow> =
  | {
      kind: "explicit";
      rowIds: ReadonlySet<string>;
      ranges?: readonly RangeSelection[];
      rowAnchorId?: string;
    }
  | {
      kind: "all-matching";
      query: Query<TRow>;
      excludedRowIds: ReadonlySet<string>;
    };

export type FocusedCell = CellRef;

export type GridStateSelection<TRow> =
  | {
      kind: "explicit";
      rowIds: readonly string[];
      ranges?: readonly RangeSelection[];
      rowAnchorId?: string;
    }
  | {
      kind: "all-matching";
      query: Query<TRow>;
      excludedRowIds: readonly string[];
    };

export interface GridState<TRow> {
  version: 1;
  columns: {
    order: readonly string[];
    widths: Record<string, number>;
    hidden: readonly string[];
    pinned: Record<string, "start" | "end">;
  };
  sort: Query<TRow>["sort"];
  filter?: Query<TRow>["filter"];
  groupBy?: Query<TRow>["groupBy"];
  expandedGroups: readonly string[];
  expandedDetail: readonly string[];
  selection: GridStateSelection<TRow>;
}

export const serializeSelection = <TRow>(selection: Selection<TRow>): GridStateSelection<TRow> => {
  if (selection.kind === "explicit") {
    const serialized: GridStateSelection<TRow> = {
      kind: "explicit",
      rowIds: [...selection.rowIds],
    };
    if (selection.ranges) {
      serialized.ranges = selection.ranges;
    }
    if (selection.rowAnchorId !== undefined) {
      serialized.rowAnchorId = selection.rowAnchorId;
    }
    return serialized;
  }

  return {
    kind: "all-matching",
    query: selection.query,
    excludedRowIds: [...selection.excludedRowIds],
  };
};

export const deserializeSelection = <TRow>(
  selection: GridStateSelection<TRow>,
): Selection<TRow> => {
  if (selection.kind === "explicit") {
    const deserialized: Selection<TRow> = {
      kind: "explicit",
      rowIds: new Set(selection.rowIds),
    };
    if (selection.ranges) {
      deserialized.ranges = selection.ranges;
    }
    if (selection.rowAnchorId !== undefined) {
      deserialized.rowAnchorId = selection.rowAnchorId;
    }
    return deserialized;
  }

  return {
    kind: "all-matching",
    query: selection.query,
    excludedRowIds: new Set(selection.excludedRowIds),
  };
};
