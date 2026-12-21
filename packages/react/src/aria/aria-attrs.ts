import type { SortClause } from "@bmesh/core";

export type AriaSortValue = "ascending" | "descending" | "none";

export type GridRootRole = "grid" | "treegrid";

/**
 * Resolves the grid's root ARIA role from its stable row model. A flat, non-expandable grid is a
 * `grid`; once rows can be expanded — grouping is active or detail rows are configured — it is a
 * `treegrid`, the only role under which WAI-ARIA permits `aria-expanded` / `aria-level` on rows.
 * Derived from configuration/state, never from which rows happen to be mounted.
 */
export const resolveGridRole = (input: {
  hasDetailRows: boolean;
  grouped: boolean;
}): GridRootRole => (input.hasDetailRows || input.grouped ? "treegrid" : "grid");

/**
 * INV-18 row terms: header rows h, draft rows d, keep-on-top rows k (today's pinned-top rows) and
 * the rows after the data (pinned-bottom and footer rows). Banner and state rows are not counted.
 */
export interface AriaRowTerms {
  /** h, default 1 (the header row). */
  readonly header?: number;
  /** d, default 0 (Draft Band rows, P12). */
  readonly drafts?: number;
  /** k, default 0 (keep-on-top / pinned-top rows). */
  readonly keepOnTop?: number;
  /** Rows after the data: pinned-bottom rows plus footer rows; default 0. */
  readonly after?: number;
}

const termsOf = (terms: number | AriaRowTerms | undefined): Required<AriaRowTerms> => {
  if (typeof terms === "number" || terms === undefined) {
    return { header: 1, drafts: 0, keepOnTop: terms ?? 0, after: 0 };
  }
  return {
    header: terms.header ?? 1,
    drafts: terms.drafts ?? 0,
    keepOnTop: terms.keepOnTop ?? 0,
    after: terms.after ?? 0,
  };
};

/** h + d + k: the offset of the first data row's `aria-rowindex` minus one. */
export const ariaBandOffset = (terms?: number | AriaRowTerms): number => {
  const t = termsOf(terms);
  return t.header + t.drafts + t.keepOnTop;
};

/**
 * `aria-rowindex` (INV-18): header 1..h; drafts h+1..h+d; keep-on-top h+d+1..h+d+k; data
 * h+d+k+1+displayIndex. The number form is the keep-on-top count (h = 1, d = 0).
 */
export const computeAriaRowIndex = (
  dataIndex: number,
  pinnedTopCountOrTerms: number | AriaRowTerms = 0,
): number => ariaBandOffset(pinnedTopCountOrTerms) + 1 + dataIndex;

/** `aria-rowindex` of a header, draft or keep-on-top row (index within its band). */
export const computeBandRowIndex = (
  band: "header" | "draft" | "keep-on-top",
  index: number,
  terms?: AriaRowTerms,
): number => {
  const t = termsOf(terms);
  if (band === "header") return 1 + index;
  if (band === "draft") return t.header + 1 + index;
  return t.header + t.drafts + 1 + index;
};

/**
 * `aria-rowcount` (INV-18): h + d + k + data rows + rows after the data; -1 while the data size is
 * unknown. The number form keeps the old signature (pinned-top, pinned-bottom).
 */
export const computeAriaRowCount = (
  totalCount: number | undefined,
  pinnedTopCount: number | AriaRowTerms = 0,
  pinnedBottomCount = 0,
): number => {
  if (totalCount === undefined) return -1;
  const t =
    typeof pinnedTopCount === "number"
      ? termsOf({ keepOnTop: pinnedTopCount, after: pinnedBottomCount })
      : termsOf(pinnedTopCount);
  return t.header + t.drafts + t.keepOnTop + totalCount + t.after;
};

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
  /** INV-18 d and footer rows (defaults 0). */
  draftCount?: number;
  footerRowCount?: number;
}): {
  "aria-colcount": number;
  "aria-rowcount": number;
  "aria-busy"?: true;
} => {
  const rowCount = computeAriaRowCount(input.totalCount, {
    drafts: input.draftCount ?? 0,
    keepOnTop: input.pinnedTopCount ?? 0,
    after: (input.pinnedBottomCount ?? 0) + (input.footerRowCount ?? 0),
  });
  const attrs: {
    "aria-colcount": number;
    "aria-rowcount": number;
    "aria-busy"?: true;
  } = {
    "aria-colcount": input.colCount,
    "aria-rowcount": rowCount,
  };
  if (input.busy) attrs["aria-busy"] = true;
  return attrs;
};
