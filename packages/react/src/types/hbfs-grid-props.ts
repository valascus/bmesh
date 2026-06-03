import type {
  Adapter,
  AdapterResult,
  BulkAction,
  ColumnFilterModel,
  CreateGridOptions,
  GridApi,
  GridError,
  GridSnapshot,
  FormatContext,
  LastChange,
  NormalizedColumn,
  PersistedGridState,
  Selection,
  SortClause,
  TotalCountPrecision,
} from "@hbfs-grid/core";
import type { ReactNode } from "react";
import type { CustomRendererRegistry, ReactColumnOverlay } from "./react-column-overlay";
import type { RequestConfirm } from "../interactions/run-row-action";

export interface RenderContext<TRow> extends FormatContext {
  gridApi: GridApi<TRow>;
  /** The latest coalesced live-update delta for this cell, or undefined if none. */
  lastChange?: LastChange | undefined;
  isFocused: boolean;
  isSelected: boolean;
  isInRangeSelection: boolean;
}

export type MessageReader = (key: string, fallback: string) => string;

export interface ColumnHeaderSlotContext<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  column: NormalizedColumn<TRow>;
  label: string;
  sortDirection?: SortClause<TRow>["direction"] | undefined;
  sortIndex?: number | undefined;
  canSort: boolean;
  canGroup: boolean;
  grouped: boolean;
  width: number;
  canHide: boolean;
  messages: MessageReader;
  actions: {
    cycleSort: (multi: boolean) => AdapterResult<void> | void;
    setSort: (direction: SortClause<TRow>["direction"]) => AdapterResult<void> | void;
    clearSort: () => AdapterResult<void> | void;
    clearAllSorts: () => AdapterResult<void>;
    groupBy: () => AdapterResult<void> | void;
    ungroup: () => AdapterResult<void> | void;
    pinStart: () => AdapterResult<void>;
    pinEnd: () => AdapterResult<void>;
    unpin: () => AdapterResult<void>;
    hide: () => AdapterResult<void>;
    setWidth: (width: number) => AdapterResult<void>;
    autosize: () => void;
  };
}

export interface ColumnFilterSlotContext<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  column: NormalizedColumn<TRow>;
  label: string;
  model: ColumnFilterModel | undefined;
  operators: readonly ColumnFilterModel["op"][];
  messages: MessageReader;
  setModel: (model: ColumnFilterModel | null) => AdapterResult<void>;
}

export interface GridToolbarSelectionContext<TRow> {
  selection: Selection<TRow>;
  count: number | undefined;
  precision: TotalCountPrecision;
  isAllMatching: boolean;
  /** Reserved for the deferred aggregates-over-selection feature (ADR-0007). Always undefined in v1. */
  selectedAggregates?: undefined;
  clear: () => void;
}

export interface GridToolbarContext<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  messages: MessageReader;
  columnFilters: GridSnapshot<TRow>["columnFilters"];
  clearAllColumnFilters: () => AdapterResult<void>;
  selection: GridToolbarSelectionContext<TRow>;
  bulkActions: readonly BulkAction<TRow>[];
  runBulkAction: (action: BulkAction<TRow>, closeMenu?: () => void) => void;
  resolveBulkAction: (action: BulkAction<TRow>) => { visible: boolean; disabled: boolean };
  /** True while the given bulk action's onClick is in flight, for aria-busy / disabled UI. */
  isBulkActionPending: (actionId: string) => boolean;
}

export interface DetailRendererContext<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  expanded: boolean;
}

export interface HBFSGridSlots<_TRow> {
  renderLoading?: () => ReactNode;
  renderError?: (error: GridError) => ReactNode;
  renderEmpty?: () => ReactNode;
  renderColumnHeaderControls?: (context: ColumnHeaderSlotContext<_TRow>) => ReactNode;
  renderColumnFilterControl?: (context: ColumnFilterSlotContext<_TRow>) => ReactNode;
  renderDetail?: (context: DetailRendererContext<_TRow>) => ReactNode;
  detailRowEstimatedHeight?: number;
  detailRowMinHeight?: number;
  detailRowMaxHeight?: number;
  actionsDisplayMax?: number;
  /**
   * When supplied, a row action declaring `requiresConfirm` awaits this before running (ADR-0007).
   * Resolves `true` to proceed, `false` to cancel. Typically wired to `useConfirmDialogState().request`.
   */
  requestConfirm?: RequestConfirm<_TRow>;
}

interface HBFSGridControlledProps<TRow> extends HBFSGridSlots<TRow> {
  api: GridApi<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  prefetchColumns?: number;
  adapter?: never;
  columns?: never;
  initialState?: never;
  getRowId?: never;
}

interface HBFSGridInlineProps<TRow>
  extends
    HBFSGridSlots<TRow>,
    Pick<CreateGridOptions<TRow>, "rowClassName" | "rowClassRules" | "rowStyle"> {
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns?: readonly ReactColumnOverlay<TRow>[];
  initialState?: PersistedGridState<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  prefetchColumns?: number;
  api?: never;
}

export type HBFSGridProps<TRow> = HBFSGridControlledProps<TRow> | HBFSGridInlineProps<TRow>;

export type {
  CellRendererProps,
  CustomRendererRegistry,
  ReactColumnOverlay,
} from "./react-column-overlay";
