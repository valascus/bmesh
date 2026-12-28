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
import type { RowRemovedEvent } from "../../interaction/track-open-row";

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
  /** Fires with the `viewState` option only. */
  readonly viewApplied: Channel<AppliedView>;
  /** Fires with the `openRow` option only. */
  readonly rowRemoved: Channel<RowRemovedEvent>;
}

const NAMES = [
  "rowClick",
  "rowFocus",
  "scroll",
  "selectionChange",
  "selectionNarrowed",
  "selectionPruned",
  "rangeSelect",
  "cellRangesChange",
  "sortChange",
  "groupByChange",
  "aggregationsChange",
  "groupExpansionChange",
  "detailExpansionChange",
  "columnsChange",
  "liveBackpressure",
  "diagnostic",
  "warning",
  "cellContextMenu",
  "rowContextMenu",
  "groupContextMenu",
  "headerContextMenu",
  "viewApplied",
  "rowRemoved",
] as const;
/** `never`, so nothing can be returned below, while a channel has no name in the list. */
type AllOf<TRow, TName> =
  Exclude<keyof GridEventChannels<TRow>, TName> extends never ? GridEventChannels<TRow> : never;

/** Creates the grid's event channels (zero-cost when no subscribers). */
export const createGridEventChannels = <TRow>(): GridEventChannels<TRow> =>
  Object.fromEntries(NAMES.map((name) => [name, createChannel<never>()])) as unknown as AllOf<
    TRow,
    (typeof NAMES)[number]
  >;

/** The read-only `GridApi["events"]` view of the channels. */
export const gridEventObservables = <TRow>(
  channels: GridEventChannels<TRow>,
): GridApi<TRow>["events"] =>
  Object.fromEntries(
    Object.entries(channels).map(([name, channel]) => [name, channel.observable]),
  ) as unknown as GridApi<TRow>["events"];
