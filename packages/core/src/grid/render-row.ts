import type { GroupRow } from "../grouping/group-rows";

export type DataRenderRow<TRow> = {
  kind: "data";
  rowId: string;
  row: TRow;
};

export type GroupRenderRow<TRow> = {
  kind: "group";
  rowId: string;
  group: GroupRow<TRow>;
  expanded: boolean;
};

export type RenderRow<TRow> = DataRenderRow<TRow> | GroupRenderRow<TRow>;

export type RenderRowHeightGetter<TRow> = (row: RenderRow<TRow>) => number;

export const getRenderRowId = <TRow>(row: RenderRow<TRow>): string => row.rowId;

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
      renderRows.push(
        ...group.children.rows.map((row) => ({ kind: "data" as const, rowId: getRowId(row), row })),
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
