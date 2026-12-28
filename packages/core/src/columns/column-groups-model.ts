/**
 * Groups of columns with a header of their own above the column headers (ADR-0029): what
 * `createGrid({ columnGroups })` receives. Presentation only (ADR-0008): no query, state, view or file knows
 * them. The shell that draws them brings the code, so core has the types and one sum.
 */
import type { GridSnapshot } from "../grid/grid-snapshot";

export interface ColumnGroup {
  readonly id: string;
  /** What the header of the group says. Default: the id. */
  readonly header?: string;
  /** The ids of its columns. Their order on screen is that of the grid, and the user may move each of them. */
  readonly columns: readonly string[];
}

/** The value of the `columnGroups` option; made by `columnGroups()` of `@bmesh/react`, which knows what is in it. */
export interface ColumnGroupsModel {
  /** The header rows now: that of the columns, and one above it unless no column of a group is visible. */
  count<TRow>(snapshot: RowsAbove<TRow>): number;
}

/** What {@link rowsAboveOf} asks of a snapshot. */
export type RowsAbove<TRow> = Pick<GridSnapshot<TRow>, "columnGroups" | "columnLayout" | "drafts">;

/** The rows between the top of a grid and its first pinned or data row: headers, and items that are created. */
export const rowsAboveOf = <TRow>(snapshot: RowsAbove<TRow>): number =>
  (snapshot.columnGroups?.count(snapshot) ?? 1) + (snapshot.drafts?.count ?? 0);
