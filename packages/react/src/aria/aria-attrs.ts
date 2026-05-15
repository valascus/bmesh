import type { SortClause } from "@bgrid/core";

export type AriaSortValue = "ascending" | "descending" | "none";

export const computeAriaRowIndex = (dataIndex: number): number => dataIndex + 2;

export const computeAriaRowCount = (totalCount: number | undefined): number | undefined =>
  totalCount === undefined ? undefined : totalCount + 1;

export const computeAriaColCount = (counts: { start: number; main: number; end: number }): number =>
  counts.start + counts.main + counts.end;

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
}): {
  "aria-colcount": number;
  "aria-rowcount"?: number;
  "aria-busy"?: true;
} => {
  const rowCount = computeAriaRowCount(input.totalCount);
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
