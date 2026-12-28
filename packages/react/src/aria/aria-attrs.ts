import type { SortClause } from "@bmesh/core";
import { headerRowsOf, type InternalGridApi } from "@bmesh/core/internal";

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
 * `aria-rowcount` without footer rows (INV-18): header rows, drafts, pinned rows and data; -1 while the number of
 * data rows is unknown or an estimate (E-23). A grouped view counts its display rows, not its leaves.
 * A footer row comes after all of them, so its `aria-rowindex` is one more.
 */
export const ariaRowsOf =
  <TRow>(
    api: Pick<
      InternalGridApi<TRow>,
      "_childRowCount" | "_groupedRowCount" | "_hasUnplacedRows" | "getCapabilities" | "getSnapshot"
    >,
  ) =>
  ({ groupBy }: { readonly groupBy: readonly unknown[] }): number => {
    const snapshot = api.getSnapshot();
    const { totalCount = -1, pinnedTop, pinnedBottom, drafts } = snapshot;
    let size = api.getCapabilities().totalCount === "exact" ? totalCount : -1;
    if (groupBy.length > 0) size = api._groupedRowCount();
    else if (size >= 0) {
      const lines = api._childRowCount?.() ?? 0;
      // A row on top may stand in the count as well, at a place that was not read yet.
      size = lines < 0 || api._hasUnplacedRows?.() ? -1 : size + lines;
    }
    if (size < 0) return -1;
    return (
      headerRowsOf(snapshot) + (drafts?.count ?? 0) + pinnedTop.length + size + pinnedBottom.length
    );
  };

export const computeAriaSort = (
  direction: SortClause<unknown>["direction"] | undefined,
): AriaSortValue => {
  if (direction === "asc") return "ascending";
  if (direction === "desc") return "descending";
  return "none";
};
