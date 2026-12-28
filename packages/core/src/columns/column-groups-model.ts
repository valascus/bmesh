/**
 * Groups of columns with a header of their own above the column headers (ADR-0029): what
 * `createGrid({ columnGroups })` receives. Presentation only (ADR-0008): no query, state, view or file knows
 * them. The shell that draws them brings the code, so core has the types and the one question below.
 */
import type { GridSnapshot } from "../grid/grid-snapshot";

export interface ColumnGroup {
  readonly id: string;
  /** What the header of the group says. Default: the id. */
  readonly header?: string;
  /** The ids of its columns. Their order on screen is that of the grid, and the user may move each of them. */
  readonly columns: readonly string[];
}

/** The value of the `columnGroups` option; made by `columnGroups()` of `@bmesh/react`. */
export interface ColumnGroupsModel {
  readonly groups: readonly ColumnGroup[];
  /** How many rows stand above the column headers now: none while no column of a group is visible. */
  headerRows<TRow>(snapshot: GridSnapshot<TRow>): number;
}

/** The header rows of a grid: `aria-rowindex` of the column headers, which are the last of them. */
export const headerRowsOf = <TRow>(snapshot: GridSnapshot<TRow>): number =>
  1 + (snapshot.columnGroups?.headerRows(snapshot) ?? 0);
