import type { GridDiagnosticEvent } from "../diagnostic";
import {
  createChannel,
  type AggregationsChangeEvent,
  type CellContextMenuEvent,
  type Channel,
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
  type SelectionPrunedEvent,
  type SortChangeEvent,
} from "../events";
import type { GridApi } from "../grid-api";

/** The grid's event channels, keyed by their `GridApi["events"]` name. */
export interface GridEventChannels<TRow> {
  readonly rowClick: Channel<RowClickEvent>;
  readonly rowFocus: Channel<RowFocusEvent<TRow>>;
  readonly scroll: Channel<GridScrollEvent>;
  readonly selectionChange: Channel<SelectionChangeEvent<TRow>>;
  readonly selectionNarrowed: Channel<SelectionNarrowedEvent>;
  readonly selectionPruned: Channel<SelectionPrunedEvent>;
  readonly cellRangesChange: Channel<CellRangesChangeEvent>;
  readonly sortChange: Channel<SortChangeEvent<TRow>>;
  readonly groupByChange: Channel<GroupByChangeEvent<TRow>>;
  readonly aggregationsChange: Channel<AggregationsChangeEvent<TRow>>;
  readonly groupExpansionChange: Channel<GroupExpansionChangeEvent>;
  readonly detailExpansionChange: Channel<DetailExpansionChangeEvent>;
  readonly liveBackpressure: Channel<LiveBackpressureEvent>;
  readonly diagnostic: Channel<GridDiagnosticEvent>;
  readonly warning: Channel<GridWarningEvent>;
  readonly cellContextMenu: Channel<CellContextMenuEvent>;
  readonly rowContextMenu: Channel<RowContextMenuEvent>;
  readonly headerContextMenu: Channel<HeaderContextMenuEvent>;
}

/** Creates the grid's event channels (zero-cost when no subscribers). */
export const createGridEventChannels = <TRow>(): GridEventChannels<TRow> => ({
  rowClick: createChannel<RowClickEvent>(),
  rowFocus: createChannel<RowFocusEvent<TRow>>(),
  scroll: createChannel<GridScrollEvent>(),
  selectionChange: createChannel<SelectionChangeEvent<TRow>>(),
  selectionNarrowed: createChannel<SelectionNarrowedEvent>(),
  selectionPruned: createChannel<SelectionPrunedEvent>(),
  cellRangesChange: createChannel<CellRangesChangeEvent>(),
  sortChange: createChannel<SortChangeEvent<TRow>>(),
  groupByChange: createChannel<GroupByChangeEvent<TRow>>(),
  aggregationsChange: createChannel<AggregationsChangeEvent<TRow>>(),
  groupExpansionChange: createChannel<GroupExpansionChangeEvent>(),
  detailExpansionChange: createChannel<DetailExpansionChangeEvent>(),
  liveBackpressure: createChannel<LiveBackpressureEvent>(),
  diagnostic: createChannel<GridDiagnosticEvent>(),
  warning: createChannel<GridWarningEvent>(),
  cellContextMenu: createChannel<CellContextMenuEvent>(),
  rowContextMenu: createChannel<RowContextMenuEvent>(),
  headerContextMenu: createChannel<HeaderContextMenuEvent>(),
});

/** The read-only `GridApi["events"]` view of the channels. */
export const gridEventObservables = <TRow>(
  channels: GridEventChannels<TRow>,
): GridApi<TRow>["events"] => ({
  rowClick: channels.rowClick.observable,
  rowFocus: channels.rowFocus.observable,
  scroll: channels.scroll.observable,
  selectionChange: channels.selectionChange.observable,
  selectionNarrowed: channels.selectionNarrowed.observable,
  selectionPruned: channels.selectionPruned.observable,
  cellRangesChange: channels.cellRangesChange.observable,
  sortChange: channels.sortChange.observable,
  groupByChange: channels.groupByChange.observable,
  aggregationsChange: channels.aggregationsChange.observable,
  groupExpansionChange: channels.groupExpansionChange.observable,
  detailExpansionChange: channels.detailExpansionChange.observable,
  liveBackpressure: channels.liveBackpressure.observable,
  diagnostic: channels.diagnostic.observable,
  warning: channels.warning.observable,
  cellContextMenu: channels.cellContextMenu.observable,
  rowContextMenu: channels.rowContextMenu.observable,
  headerContextMenu: channels.headerContextMenu.observable,
});
