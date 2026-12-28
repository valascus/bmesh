import type { FocusedCell, RangeSelection } from "../selection/selection";
import type { Selection } from "../selection/sel";
import type { TotalsState } from "../totals/totals-model";
import type { LiveState } from "../live/live-model";
import type { BMeshMessages } from "../i18n/messages";
import type { ColumnFiltersState } from "../filtering/column-filter-model";
import type { ColumnGroupsModel } from "../columns/column-groups-model";
import type { ColumnLayoutState } from "./column-layout";
import type { RowFormatConfig } from "./conditional-format";
import type { GridQueryState } from "./grid-state-machine";
import type { RenderRow, RenderRowMetrics } from "./render-row";
import type { ViewportState } from "./viewport";

export interface ScrollToRowOptions {
  align?: "start" | "center" | "end" | "auto";
}

export interface PendingScrollRequest {
  id: number;
  rowId: string;
  opts?: ScrollToRowOptions;
}

export interface PendingFocusRequest {
  id: number;
  rowId: string;
  columnId?: string;
}

/** Items that are being created above the rows. */
export interface DraftsState {
  readonly count: number;
  /** Columns that show because an item needs a value there, whatever the view says. */
  readonly forcedVisibleColumns: readonly string[];
}

export interface GridSnapshot<TRow> {
  queryState: GridQueryState<TRow>;
  locale?: string;
  /**
   * Visible rows from the latest grid-level projection. Cell and row patches may update
   * row/cell subscribers without emitting a grid-level snapshot; use GridApi.getRow,
   * getCellValue, or getFormattedCellValue when a consumer needs patch-fresh values.
   */
  rows: readonly RenderRow<TRow>[];
  rowsStartIndex: number;
  rowsStartOffset?: number;
  scrollHeight?: number;
  rowIdByIndex: readonly string[];
  renderRowMetrics?: RenderRowMetrics;
  pinnedTop: readonly TRow[];
  pinnedBottom: readonly TRow[];
  totalCount?: number;
  viewport: ViewportState;
  columnLayout: ColumnLayoutState<TRow>;
  /** The groups of columns that the shell draws a header for; present with the `columnGroups` option. */
  columnGroups?: ColumnGroupsModel | undefined;
  /** Items that are being created above the rows (`@bmesh/editing`). */
  drafts?: DraftsState | undefined;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  messages?: BMeshMessages;
  rowFormat?: RowFormatConfig<TRow> | undefined;
  columnFilters?: ColumnFiltersState;
  pendingScrollRequest?: PendingScrollRequest;
  pendingFocusRequest?: PendingFocusRequest | undefined;
  selection: Selection<TRow>;
  /** Whether live changes wait and how many; present with the `live` option. */
  live?: LiveState;
  /** The sums over all matching rows; present with the `totals` option. */
  totals?: TotalsState;
  /** Row id a Shift-range starts from: the last row toggled by a user or `selectRows`. */
  selectionAnchorId?: string | undefined;
  /**
   * `true` while `aux:resolve-paths` finds the groups of ids whose rows are not loaded. Group
   * checkboxes are disabled meanwhile (master plan §8.4.4b).
   */
  selectionResolving?: true | undefined;
  /** `true` while a Shift-range (`selectRange`) waits for rows that are not loaded. */
  rangeResolving?: true | undefined;
  /** Cell ranges, a separate store from the row selection (`api.setCellRanges`). */
  cellRanges?: readonly RangeSelection[];
  focusedCell?: FocusedCell;
}
