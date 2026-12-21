import type {
  AdapterResult,
  BulkAction,
  ColumnFilterModel,
  ColumnLayoutState,
  GridApi,
  GridError,
  GridSnapshot,
  FormatContext,
  LastChange,
  NormalizedColumn,
  RenderRow,
  Selection,
  SortClause,
  TotalCountPrecision,
} from "@bmesh/core";
import type { ReactNode } from "react";
import type { CustomRendererRegistry } from "./react-column-overlay";
import type { UseGridApiOptions } from "../hooks/use-grid-api";
import type { LiveState } from "./v2-contracts";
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
  /** Menus and popovers render into this container (`portalContainer` option, R-APP-34). */
  portalContainer?: HTMLElement | null | undefined;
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
  /** Menus and popovers render into this container (`portalContainer` option, R-APP-34). */
  portalContainer?: HTMLElement | null | undefined;
  operators: readonly ColumnFilterModel["op"][];
  messages: MessageReader;
  /** Sets this column's filter through the debounced input path (`{ debounce: true }`). */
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
  /** Menus and popovers render into this container (`portalContainer` option, R-APP-34). */
  portalContainer?: HTMLElement | null | undefined;
  messages: MessageReader;
  /** Column layout (all zones plus hidden), for chips and column pickers. */
  columnLayout: ColumnLayoutState<TRow>;
  /** Locale and message bundle for formatting chip labels. */
  formatContext: FormatContext;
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

/** §7.8 `renderError` context. */
export interface GridErrorRenderContext {
  readonly error: GridError;
  readonly retry: () => void;
  readonly hasRows: boolean;
}

/**
 * §7.8 `renderEmpty` context. `hasFilter`, `activeSlots`, `reason` and `clearFilters()` exclude the
 * "scope" slot (RC-N-7).
 */
export interface GridEmptyRenderContext {
  readonly reason: "no-data" | "no-results";
  readonly hasFilter: boolean;
  readonly activeSlots: readonly string[];
  readonly clearFilters: () => void;
}

/** §7.8 `renderBanner` context (sticky banner row under the header). */
export interface GridBannerRenderContext {
  readonly live: LiveState;
  readonly applyPending: () => void;
}

/** §7.9 group row context. Placeholder until P4 replaces it with the group-tree node. */
export interface GroupRowRenderContext<TRow> {
  readonly api: GridApi<TRow>;
  readonly row: RenderRow<TRow>;
}

/** §7.8 child-rows status context (P4 renders it). */
export interface ChildRowsStatusRenderContext {
  readonly parentId: string;
  readonly status: "loading" | "error";
  readonly retry: () => void;
}

/** §7.8 Footer context. */
export interface FooterRenderContext<TRow> {
  readonly api: GridApi<TRow>;
  readonly totalCount: number | undefined;
  readonly rowCount: number;
  readonly messages: MessageReader;
}

export type BMeshFooterMode = "auto" | "totals" | "count" | "none";

export interface BMeshSlots<_TRow> {
  renderLoading?: () => ReactNode;
  renderError?: (context: GridErrorRenderContext) => ReactNode;
  renderEmpty?: (context: GridEmptyRenderContext) => ReactNode;
  renderBanner?: (context: GridBannerRenderContext) => ReactNode;
  renderGroupRow?: (context: GroupRowRenderContext<_TRow>) => ReactNode;
  renderChildRowsStatus?: (context: ChildRowsStatusRenderContext) => ReactNode;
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

/** Props of the one-piece `<BMesh>` besides the api source (§7.8). */
export interface BMeshChromeProps<TRow> extends BMeshSlots<TRow> {
  customRenderers?: CustomRendererRegistry<TRow>;
  prefetchColumns?: number;
  /** Accessible name of the Grid element; one of the two is required (dev error otherwise). */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** App chrome rendered inside Root, above (outside) the Grid. */
  toolbar?: ReactNode;
  /** Footer mode or a custom footer renderer. Default: no footer row. */
  footer?: BMeshFooterMode | ((context: FooterRenderContext<TRow>) => ReactNode);
  /** Rendered in a `<BMesh.Overlay>` inside Root. */
  overlay?: ReactNode;
}

interface BMeshControlledProps<TRow> extends BMeshChromeProps<TRow> {
  api: GridApi<TRow>;
  adapter?: never;
  columns?: never;
  initialState?: never;
  getRowId?: never;
}

type BMeshInlineProps<TRow> = BMeshChromeProps<TRow> &
  UseGridApiOptions<TRow> & {
    api?: never;
  };

export type BMeshProps<TRow> = BMeshControlledProps<TRow> | BMeshInlineProps<TRow>;

export type {
  CellRendererProps,
  CustomRendererRegistry,
  ReactColumnOverlay,
} from "./react-column-overlay";
