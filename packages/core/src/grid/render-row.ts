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
): RenderRow<TRow>[] => {
  const result: RenderRow<TRow>[] = [];

  for (const row of rows) {
    result.push(row);
    // Only insert detail rows after data rows that are in expandedDetail set
    if (row.kind === "data" && expandedDetail.has(row.rowId)) {
      const detailRow: DetailRenderRow<TRow> = {
        kind: "detail",
        rowId: getDetailRowId(row.rowId),
        parentRowId: row.rowId,
        row: row.row,
        level: (row.level ?? 0) + 1,
      };
      result.push(detailRow);
    }
  }

  return result;
};

export interface RenderRowMetrics {
  totalHeight: number;
  offsets: readonly number[];
  heights: readonly number[];
  indexAtOffset(offset: number): number;
}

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

  return {
    totalHeight,
    offsets,
    heights,
    indexAtOffset(offset) {
      let index = 0;
      for (let i = 0; i < offsets.length; i += 1) {
        if ((offsets[i] ?? 0) <= offset) index = i;
        else break;
      }
      return index;
    },
  };
};

interface FlattenRenderRowsInput<TRow> {
  rows?: readonly TRow[];
  groups?: readonly GroupRow<TRow>[];
  expanded: ReadonlySet<string>;
  getRowId: (row: TRow) => string;
}

const flattenGroups = <TRow>(
  groups: readonly GroupRow<TRow>[],
  expanded: ReadonlySet<string>,
  getRowId: (row: TRow) => string,
): RenderRow<TRow>[] => {
  const renderRows: RenderRow<TRow>[] = [];

  for (const group of groups) {
    const isExpanded = expanded.has(group.id);
    renderRows.push({ kind: "group", rowId: group.id, group, expanded: isExpanded });
    if (!isExpanded || !group.children) continue;
    if (group.children.kind === "groups") {
      renderRows.push(...flattenGroups(group.children.groups, expanded, getRowId));
    } else {
      const leafCount = group.children.rows.length;
      renderRows.push(
        ...group.children.rows.map((row, index) => ({
          kind: "data" as const,
          rowId: getRowId(row),
          row,
          level: group.level + 1,
          posInSet: index + 1,
          // group.rowCount is the authoritative total; fall back to the loaded leaf count.
          setSize: group.rowCount ?? leafCount,
        })),
      );
    }
  }

  return renderRows;
};

export const flattenRenderRows = <TRow>({
  rows,
  groups,
  expanded,
  getRowId,
}: FlattenRenderRowsInput<TRow>): RenderRow<TRow>[] => {
  if (groups !== undefined) {
    return flattenGroups(groups, expanded, getRowId);
  }
  return (rows ?? []).map((row) => ({ kind: "data", rowId: getRowId(row), row }));
};
