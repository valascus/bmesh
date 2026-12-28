import type {
  AdapterResult,
  AggregateValue,
  BulkAction,
  ResolvedActionState,
  ColumnFilterModel,
  ColumnLayoutState,
  GridApi,
  GridError,
  GridSnapshot,
  GroupPath,
  PathKey,
  RowClickEvent,
  GroupTreeNodeStatus,
  FormatContext,
  LastChange,
  LiveState,
  NormalizedColumn,
  Selection,
  SelectionChangeEvent,
  SortClause,
  TotalCountPrecision,
} from "@bmesh/core";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import type { CustomRendererRegistry } from "./react-column-overlay";
import type { UseGridApiOptions } from "../hooks/use-grid-api";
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
  /** Every matching row is selected; false once one was unticked: show `count` then. */
  isAllMatching: boolean;
  /** A Shift-range is being read: the selection is about to change, and bulk actions wait. */
  resolving: boolean;
  /** Reserved for the deferred aggregates-over-selection feature (ADR-0007). Always undefined for now. */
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
  resolveBulkAction: (action: BulkAction<TRow>) => ResolvedActionState;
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

/**
 * §7.9 `renderGroupRow` context. The grid supplies the row and its `role`, `aria-level`,
 * `aria-expanded`, `aria-setsize`/`aria-posinset`, position and the label cell; the renderer returns
 * the content of that cell. It runs again only when its group, the column layout, the locale or the
 * renderer itself changes, so pass a stable function.
 */
export interface GroupRowRenderContext<TRow, TMeta = unknown> {
  readonly path: GroupPath;
  readonly pathKey: PathKey;
  /** 0 = top level. */
  readonly level: number;
  /** The grouping column. */
  readonly column: NormalizedColumn<TRow>;
  /** What the user sees. Of rows in memory the value of the first row; `path` has the key of the group. */
  readonly key: unknown;
  /** The key through the grouping column's formatting; "(empty)" for null, undefined, "" and NaN. */
  readonly label: string;
  readonly rowCount: number | null;
  readonly childCount: number | null;
  readonly aggregates: Readonly<Record<string, AggregateValue>>;
  /** Adapter metadata, e.g. `ServerGroupMeta`. */
  readonly meta: TMeta | undefined;
  readonly expanded: boolean;
  /** `false`: nothing can bring its rows, and it stays closed (`GroupRenderRow.whyClosed`). */
  readonly canExpand: boolean;
  /** Load state of the children: "unloaded" while collapsed. */
  readonly status: GroupTreeNodeStatus;
  toggleExpanded(): void;
  /** Requests the failed blocks again. */
  retry(): void;
  /** Spread on a custom toggle button to keep the keyboard and ARIA. */
  readonly toggleProps: {
    readonly "aria-expanded": boolean;
    /** Only on a group that stays closed, with the reason in `title`. */
    readonly "aria-disabled"?: true;
    readonly title?: string;
    readonly "data-bmesh-group-toggle": "";
    readonly onClick: () => void;
    readonly tabIndex: -1;
  };
  /**
   * Spread on an empty `<span>`: the place of the group's checkbox. The column of `selectionColumn()`
   * puts it there and keeps its state, which changes without a render of the row. A grid without that
   * column shows nothing there.
   */
  readonly checkboxProps: { readonly "data-bmesh-group-checkbox": string; readonly hidden: true };
  /**
   * Cells lined up with the columns, for subtotals. `render` runs once per visible column after the
   * first; a column it returns nothing for gets no cell. Call it while `renderGroupRow` runs, not
   * from a component it returns: the grid places the cells next to the label cell.
   */
  readonly columnCells: (
    render: (columnId: string, value: AggregateValue | undefined) => ReactNode,
  ) => ReactNode;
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
  /** `totalCount`, or how many rows are loaded while that is not known. */
  readonly rowCount: number;
  /** How well the adapter counts: say "about" for `approximate`. */
  readonly precision: TotalCountPrecision;
  readonly messages: MessageReader;
}

/** `<BMesh.Footer>` counts in every mode but `none`; sums are a part of their own, `<TotalsFooter>`. */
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
  detailRowMinHeight?: number;
  detailRowMaxHeight?: number;
  actionsDisplayMax?: number;
  /**
   * A row action declaring `requiresConfirm` awaits this, and does not run without it (ADR-0007).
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
  /** Footer mode, a custom footer renderer, or a footer row such as `<TotalsFooter />`. Default: none. */
  footer?: BMeshFooterMode | ReactElement | ((context: FooterRenderContext<TRow>) => ReactNode);
  /** Rendered in a `<BMesh.Overlay>` inside Root. */
  overlay?: ReactNode;
  /** On the outer element of the grid, `.bmesh-root`, beside its own class. */
  className?: string | undefined;
  style?: CSSProperties | undefined;
  /** As `useGridEvent(api, "rowClick", ...)`. */
  onRowClick?: (event: RowClickEvent) => void;
  /** As `useGridEvent(api, "selectionChange", ...)`. */
  onSelectionChange?: (event: SelectionChangeEvent<TRow>) => void;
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
  HeaderLabelProps,
  ReactColumnOverlay,
} from "./react-column-overlay";
