import type { SortClause } from "@bgrid/core";

export type AriaSortValue = "ascending" | "descending" | "none";

export const computeAriaRowIndex = (dataIndex: number, pinnedTopCount = 0): number =>
  dataIndex + pinnedTopCount + 2;

export const computeAriaRowCount = (
  totalCount: number | undefined,
  pinnedTopCount = 0,
  pinnedBottomCount = 0,
): number | undefined =>
  totalCount === undefined ? undefined : totalCount + pinnedTopCount + pinnedBottomCount + 1;

export const computeAriaColCount = (counts: { start: number; main: number; end: number }): number =>
  counts.start + counts.main + counts.end;

export const computeAriaColIndex = (input: {
  pane: "start" | "main" | "end";
  index: number;
  visibleStartCount: number;
  visibleMainCount: number;
  mainFirstIndex?: number;
}): number => {
  if (input.pane === "start") return input.index + 1;
  if (input.pane === "main") {
    return input.visibleStartCount + (input.mainFirstIndex ?? 0) + input.index + 1;
  }
  return input.visibleStartCount + input.visibleMainCount + input.index + 1;
};

export const computeAriaSort = (
  direction: SortClause<unknown>["direction"] | undefined,
): AriaSortValue => {
  if (direction === "asc") return "ascending";
  if (direction === "desc") return "descending";
  return "none";
};

export const gridAriaAttrs = (input: {
  totalCount: number | undefined;
  colCount: number;
  busy: boolean;
  pinnedTopCount?: number;
  pinnedBottomCount?: number;
}): {
  "aria-colcount": number;
  "aria-rowcount"?: number;
  "aria-busy"?: true;
} => {
  const rowCount = computeAriaRowCount(
    input.totalCount,
    input.pinnedTopCount,
    input.pinnedBottomCount,
  );
  const attrs: {
    "aria-colcount": number;
    "aria-rowcount"?: number;
    "aria-busy"?: true;
  } = {
    "aria-colcount": input.colCount,
  };
  if (rowCount !== undefined) attrs["aria-rowcount"] = rowCount;
  if (input.busy) attrs["aria-busy"] = true;
  return attrs;
};
