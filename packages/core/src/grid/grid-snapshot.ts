import type { FocusedCell, Selection } from "../selection/selection";
import type { LiveState } from "../live/live-model";
import type { BMeshMessages } from "../i18n/messages";
import type { ColumnFiltersState } from "../filtering/column-filter-model";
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
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  messages?: BMeshMessages;
  rowFormat?: RowFormatConfig<TRow>;
  columnFilters?: ColumnFiltersState;
  pendingScrollRequest?: PendingScrollRequest;
  pendingFocusRequest?: PendingFocusRequest | undefined;
  selection: Selection<TRow>;
  /** Whether live changes wait and how many; present with the `live` option. */
  live?: LiveState;
  focusedCell?: FocusedCell;
}
