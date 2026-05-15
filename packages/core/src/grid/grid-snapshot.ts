import type { FocusedCell, Selection } from "../selection/selection";
import type { ColumnLayoutState } from "./column-layout";
import type { GridQueryState } from "./grid-state-machine";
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
  field?: string;
}

export interface GridSnapshot<TRow> {
  queryState: GridQueryState<TRow>;
  rows: readonly TRow[];
  rowsStartIndex: number;
  rowIdByIndex: readonly string[];
  totalCount?: number;
  viewport: ViewportState;
  columnLayout: ColumnLayoutState<TRow>;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  pendingScrollRequest?: PendingScrollRequest;
  pendingFocusRequest?: PendingFocusRequest;
  selection: Selection<TRow>;
  focusedCell?: FocusedCell<TRow>;
}
