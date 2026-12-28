import type { GroupRow } from "../grouping/group-rows";

export type DataRenderRow<TRow> = {
  kind: "data";
  rowId: string;
  row: TRow;
  /** 0-based hierarchy depth; set only when the row is nested under a group (treegrid model). */
  level?: number;
  /** 1-based position among the parent group's leaf children (treegrid `aria-posinset`). */
  posInSet?: number;
  /** Total leaf children of the parent group (treegrid `aria-setsize`). */
  setSize?: number;
  /** Set on a row that has child rows. */
  tree?: TreeInfo;
};

export interface TreeInfo {
  /** Number of child rows the parent declares. */
  readonly count: number;
  readonly expanded: boolean;
}

/**
 * A line under a parent data row (D-25): `rowId` is `getChildRowId(parentRowId, <id of the line>)`,
 * because the ids that the app gives its lines may be those of data rows, or of lines of other
 * parents. Or a status row, in place of the lines or, after a failed refresh, below them: then
 * `status` is set, `row` is not and `rowId` is `children:${parentRowId}`.
 */
export type ChildRenderRow<TRow> = {
  kind: "child";
  rowId: string;
  parentRowId: string;
  row?: TRow;
  status?: "loading" | "error" | "empty";
  /** 0-based hierarchy depth (parent data-row depth + 1). */
  level: number;
  posInSet?: number;
  setSize?: number;
};

export type GroupRenderRow<TRow> = {
  kind: "group";
  rowId: string;
  group: GroupRow<TRow>;
  expanded: boolean;
  /**
   * `false`: it stays closed, because nothing can bring its rows. The adapter has no children of its own for
   * it, and no filter can say the group. `toggleGroup` returns an error that says why.
   */
  canExpand?: false;
  /** 1-based position among the sibling groups (treegrid `aria-posinset`). */
  posInSet?: number;
  /** Number of sibling groups, once the adapter reported it (treegrid `aria-setsize`). */
  setSize?: number;
};

export type DetailRenderRow<TRow> = {
  kind: "detail";
  rowId: string;
  parentRowId: string;
  row: TRow;
  /** 0-based hierarchy depth (parent data-row depth + 1). */
  level?: number;
};

/**
 * A slot whose block is not loaded: its position is known, its content is not. `rowId` is
 * `${scope}#${offset}` (E-45). It is not selectable and has no row data.
 */
export type PlaceholderRenderRow = {
  kind: "placeholder";
  rowId: string;
  /** 0-based hierarchy depth. */
  level: number;
  /** `"error"`: the block failed and waits for `api.retry()`; it is never retried on its own. */
  state: "loading" | "error";
};

export type RenderRow<TRow> =
  | DataRenderRow<TRow>
  | GroupRenderRow<TRow>
  | DetailRenderRow<TRow>
  | ChildRenderRow<TRow>
  | PlaceholderRenderRow;

/** @internal The height of one render row. */
export type RenderRowHeightGetter<TRow> = (row: RenderRow<TRow>) => number;

export const getRenderRowId = <TRow>(row: RenderRow<TRow>): string => row.rowId;

export const getDetailRowId = (parentRowId: string): string => `detail:${parentRowId}`;

/**
 * The id of a line inside the grid. Different pairs give different ids: the first `/` ends the id
 * of the parent.
 */
export const getChildRowId = (parentRowId: string, lineId: string): string =>
  `child:${parentRowId.replace(/[%/]/g, encodeURIComponent)}/${lineId}`;

export const insertDetailRows = <TRow>(
  rows: RenderRow<TRow>[],
  expandedDetail: ReadonlySet<string>,
): RenderRow<TRow>[] =>
  rows.flatMap((row): readonly RenderRow<TRow>[] =>
    // Only after data rows that are expanded.
    row.kind === "data" && expandedDetail.has(row.rowId)
      ? [
          row,
          {
            kind: "detail",
            rowId: getDetailRowId(row.rowId),
            parentRowId: row.rowId,
            row: row.row,
            level: (row.level ?? 0) + 1,
          },
        ]
      : [row],
  );

export interface RenderRowMetrics {
  totalHeight: number;
  offsets: readonly number[];
  heights: readonly number[];
}

/** @internal Offsets and heights of render rows, for the store of `@bmesh/react`. */
export const computeRenderRowMetrics = <TRow>(
  rows: readonly RenderRow<TRow>[],
  getRowHeight: RenderRowHeightGetter<TRow>,
): RenderRowMetrics => {
  const offsets: number[] = [];
  const heights: number[] = [];
  let totalHeight = 0;

  for (const row of rows) {
    offsets.push(totalHeight);
    const height = getRowHeight(row);
    heights.push(height);
    totalHeight += height;
  }

  return { totalHeight, offsets, heights };
};
