import type { GridDiagnosticEvent } from "../diagnostic";
import {
  createChannel,
  type AggregationsChangeEvent,
  type CellContextMenuEvent,
  type Channel,
  type ColumnsChangeEvent,
  type DetailExpansionChangeEvent,
  type GridScrollEvent,
  type GridWarningEvent,
  type GroupByChangeEvent,
  type GroupExpansionChangeEvent,
  type HeaderContextMenuEvent,
  type LiveBackpressureEvent,
  type RowClickEvent,
  type RowContextMenuEvent,
  type RowFocusEvent,
  type CellRangesChangeEvent,
  type SelectionChangeEvent,
  type SelectionNarrowedEvent,
  type RangeSelectEvent,
  type SelectionPrunedEvent,
  type SortChangeEvent,
} from "../events";
import type { GridApi } from "../grid-api";
import type { AppliedView } from "../../view-state/view-state";

/** The grid's event channels, keyed by their `GridApi["events"]` name. */
export interface GridEventChannels<TRow> {
  readonly rowClick: Channel<RowClickEvent>;
  readonly rowFocus: Channel<RowFocusEvent<TRow>>;
  readonly scroll: Channel<GridScrollEvent>;
  readonly selectionChange: Channel<SelectionChangeEvent<TRow>>;
  readonly selectionNarrowed: Channel<SelectionNarrowedEvent>;
  readonly selectionPruned: Channel<SelectionPrunedEvent>;
  readonly rangeSelect: Channel<RangeSelectEvent>;
  readonly cellRangesChange: Channel<CellRangesChangeEvent>;
  readonly sortChange: Channel<SortChangeEvent<TRow>>;
  readonly groupByChange: Channel<GroupByChangeEvent<TRow>>;
  readonly aggregationsChange: Channel<AggregationsChangeEvent<TRow>>;
  readonly groupExpansionChange: Channel<GroupExpansionChangeEvent>;
  readonly detailExpansionChange: Channel<DetailExpansionChangeEvent>;
  readonly columnsChange: Channel<ColumnsChangeEvent>;
  readonly liveBackpressure: Channel<LiveBackpressureEvent>;
  readonly diagnostic: Channel<GridDiagnosticEvent>;
  readonly warning: Channel<GridWarningEvent>;
  readonly cellContextMenu: Channel<CellContextMenuEvent>;
  readonly rowContextMenu: Channel<RowContextMenuEvent>;
  readonly groupContextMenu: Channel<RowContextMenuEvent>;
  readonly headerContextMenu: Channel<HeaderContextMenuEvent>;
  /** Added by the `viewState` option. */
  viewApplied?: Channel<AppliedView>;
}

/** Creates the grid's event channels (zero-cost when no subscribers). */
export const createGridEventChannels = <TRow>(): GridEventChannels<TRow> => ({
  rowClick: createChannel<RowClickEvent>(),
  rowFocus: createChannel<RowFocusEvent<TRow>>(),
  scroll: createChannel<GridScrollEvent>(),
  selectionChange: createChannel<SelectionChangeEvent<TRow>>(),
  selectionNarrowed: createChannel<SelectionNarrowedEvent>(),
  selectionPruned: createChannel<SelectionPrunedEvent>(),
  rangeSelect: createChannel<RangeSelectEvent>(),
  cellRangesChange: createChannel<CellRangesChangeEvent>(),
  sortChange: createChannel<SortChangeEvent<TRow>>(),
  groupByChange: createChannel<GroupByChangeEvent<TRow>>(),
  aggregationsChange: createChannel<AggregationsChangeEvent<TRow>>(),
  groupExpansionChange: createChannel<GroupExpansionChangeEvent>(),
  detailExpansionChange: createChannel<DetailExpansionChangeEvent>(),
  columnsChange: createChannel<ColumnsChangeEvent>(),
  liveBackpressure: createChannel<LiveBackpressureEvent>(),
  diagnostic: createChannel<GridDiagnosticEvent>(),
  warning: createChannel<GridWarningEvent>(),
  cellContextMenu: createChannel<CellContextMenuEvent>(),
  rowContextMenu: createChannel<RowContextMenuEvent>(),
  groupContextMenu: createChannel<RowContextMenuEvent>(),
  headerContextMenu: createChannel<HeaderContextMenuEvent>(),
});

/** The read-only `GridApi["events"]` view of the channels. */
export const gridEventObservables = <TRow>(
  channels: GridEventChannels<TRow>,
): GridApi<TRow>["events"] =>
  Object.fromEntries(
    Object.entries(channels).map(([name, channel]) => [name, channel.observable]),
  ) as unknown as GridApi<TRow>["events"];
