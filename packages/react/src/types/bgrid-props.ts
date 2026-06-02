import type {
  Adapter,
  AdapterResult,
  ColumnFilterModel,
  CreateGridOptions,
  GridApi,
  GridError,
  GridSnapshot,
  FormatContext,
  NormalizedColumn,
  PersistedGridState,
  SortClause,
} from "@bgrid/core";
import type { ReactNode } from "react";
import type { CustomRendererRegistry, ReactColumnOverlay } from "./react-column-overlay";

export interface RenderContext<TRow> extends FormatContext {
  gridApi: GridApi<TRow>;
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

export interface GridToolbarContext<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  messages: MessageReader;
  columnFilters: GridSnapshot<TRow>["columnFilters"];
  clearAllColumnFilters: () => AdapterResult<void>;
}

export interface DetailRendererContext<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  expanded: boolean;
}

export interface BGridSlots<_TRow> {
  renderLoading?: () => ReactNode;
  renderError?: (error: GridError) => ReactNode;
  renderEmpty?: () => ReactNode;
  renderColumnHeaderControls?: (context: ColumnHeaderSlotContext<_TRow>) => ReactNode;
  renderColumnFilterControl?: (context: ColumnFilterSlotContext<_TRow>) => ReactNode;
  renderDetail?: (context: DetailRendererContext<_TRow>) => ReactNode;
  detailRowEstimatedHeight?: number;
  detailRowMinHeight?: number;
  detailRowMaxHeight?: number;
}

interface BGridControlledProps<TRow> extends BGridSlots<TRow> {
  api: GridApi<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  prefetchColumns?: number;
  adapter?: never;
  columns?: never;
  initialState?: never;
  getRowId?: never;
}

interface BGridInlineProps<TRow>
  extends
    BGridSlots<TRow>,
    Pick<CreateGridOptions<TRow>, "rowClassName" | "rowClassRules" | "rowStyle"> {
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns?: readonly ReactColumnOverlay<TRow>[];
  initialState?: PersistedGridState<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  prefetchColumns?: number;
  api?: never;
}

export type BGridProps<TRow> = BGridControlledProps<TRow> | BGridInlineProps<TRow>;

export type {
  CellRendererProps,
  CustomRendererRegistry,
  ReactColumnOverlay,
} from "./react-column-overlay";
