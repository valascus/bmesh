import type { Query } from "../adapter/query";
import type { Field } from "../columns/column-def";

export interface CellRef<TRow> {
  rowId: string;
  field: Field<TRow>;
}

export interface RangeSelection<TRow> {
  anchor: CellRef<TRow>;
  focus: CellRef<TRow>;
}

export type Selection<TRow> =
  | {
      kind: "explicit";
      rowIds: ReadonlySet<string>;
      ranges?: readonly RangeSelection<TRow>[];
    }
  | {
      kind: "all-matching";
      query: Query<TRow>;
      excludedRowIds: ReadonlySet<string>;
    };

export type FocusedCell<TRow> = CellRef<TRow>;

export type GridStateSelection<TRow> =
  | {
      kind: "explicit";
      rowIds: readonly string[];
      ranges?: readonly RangeSelection<TRow>[];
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
    return deserialized;
  }

  return {
    kind: "all-matching",
    query: selection.query,
    excludedRowIds: new Set(selection.excludedRowIds),
  };
};
