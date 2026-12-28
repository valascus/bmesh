export type {
  Adapter,
  FlatGetRowsResponse,
  GetRowsResponse,
  GetRowsResponseBase,
  GetRowsResult,
  GroupChildrenRequest,
  GroupedGetRowsResponse,
} from "./adapter/adapter";
export type {
  AdapterCapabilities,
  AggregationCapabilities,
  AggregationFunction,
  ExportFormat,
  FilteringCapabilities,
  GroupingCapabilities,
  PaginationMode,
  SearchCapabilities,
  SortingCapabilities,
  TotalCountPrecision,
} from "./adapter/capabilities";
export { defaultInMemoryCapabilities } from "./adapter/capabilities";
export type { AdapterResult, GridError, GridErrorKind } from "./adapter/errors";
export { err, gridError, ok } from "./adapter/errors";
export type {
  AggregationClause,
  ComputedColumnRequest,
  CursorRange,
  FalseFilterExpr,
  FilterExpr,
  FilterSlotName,
  GroupClause,
  IdInFilterExpr,
  JsonValue,
  OffsetRange,
  Predicate,
  Query,
  Range,
  SearchSpec,
  SortClause,
} from "./adapter/query";
export type {
  AdapterExportResult,
  ExportDataResult,
  ExportRequest,
  ExportSelectionPayload,
} from "./adapter/export-request";
export type {
  Precision,
  RowIdResolverCapability,
  SelectionFilter,
  SelectionSummary,
} from "./adapter/selection-filter";
export type { AggregateValue, DecimalString, DimensionedAggregate } from "./aggregates/aggregates";
/** Exact money helpers: BigInt minor units, currency scales, display formatting (master plan §7.10, INV-10). */
export {
  compareDimensions,
  currencyScale,
  DecimalAccumulator,
  EMPTY_MONEY,
  formatDecimal,
  formatMoney,
  MAX_DECIMAL_SCALE,
  MONEY_MINUS,
  parseDecimal,
  rescaleMinor,
  splitMoney,
  sumByDimension,
} from "./values/money";
export type {
  DecimalParts,
  DimensionSum,
  FormatMoneyOptions,
  SplitMoneyOptions,
  SumByDimensionOptions,
} from "./values/money";
/** Per-column value roles (sort, filter, search, export, copy, server key) with §7.15 defaults (D-24). */
export {
  compareSortKeys,
  createColumnValuesModel,
  createSearchPredicate,
  normalizeSortKey,
  remoteColumnCapability,
  resolveColumnValues,
  resolveSortClauses,
  searchableColumnIds,
  sortRowsByKeys,
} from "./values/column-values-model";
export type {
  ColumnValuesModel,
  RemoteColumnCapability,
  ResolvedColumnValues,
  ResolvedSortClause,
  SortKey,
} from "./values/column-values-model";
/** One `AggregationClause` with `by`, per dimension combination, exact for money (D-20). */
export { aggregateByDimension } from "./grouping/aggregate-by-dimension";
export { isAllFilteredRequest, isSelectionRequest } from "./adapter/export-request";
export type {
  Action,
  ActionBase,
  ActionContext,
  ActionsColumnDef,
  BooleanColumnDef,
  BulkAction,
  DisabledState,
  ColumnDef,
  ColumnSource,
  ColumnType,
  ColumnValueModel,
  CurrencyColumnDef,
  CustomColumnDef,
  DateColumnDef,
  EnumColumnDef,
  Field,
  FieldBackedColumnDef,
  NumberColumnDef,
  RowAction,
  StringColumnDef,
  ValueGetter,
} from "./columns/column-def";
export { getColumnValue, isFieldBackedColumn, isGroupable } from "./columns/column-def";
export type { ColumnGroup, ColumnGroupsModel } from "./columns/column-groups-model";
export { resolveBulkActionState, resolveRowActionState } from "./columns/action-resolution";
export type { ResolvedActionState } from "./columns/action-resolution";
export type {
  ColumnFilterDateValue,
  ColumnFilterModel,
  ColumnFilterScalarValue,
  ColumnFilterValue,
  ColumnFiltersState,
  GetColumnFilterOperatorsInput,
  ListColumnFilterOperator,
  NullColumnFilterOperator,
  ScalarColumnFilterOperator,
} from "./filtering/column-filter-model";
export {
  getColumnFilterOperators,
  isColumnFilterOperator,
  normalizeColumnFilterModel,
} from "./filtering/column-filter-model";
export { evaluateFilter, validateFilter } from "./filtering/evaluate-filter";
export {
  Operator,
  allOperators,
  isOperatorValidForColumnType,
  validOperatorsByColumnType,
} from "./filtering/operators";
export { aggregateRows } from "./grouping/aggregate";
export type { AggregationResult, AggregationValue } from "./grouping/aggregate";
export { groupRows } from "./grouping/group-rows";
export type { GroupChildren, GroupRow, GroupScopePart } from "./grouping/group-rows";
export type { ColumnLayoutState } from "./grid/column-layout";
export type { ColumnOverlay, FormatContext, NormalizedColumn } from "./grid/column-overlay";
export {
  deriveCellClasses,
  deriveCellStyle,
  deriveRowClasses,
  deriveRowStyle,
} from "./grid/conditional-format";
export type {
  CellClassNameConfig,
  CellClassRules,
  CellFormatConfig,
  CellStyleConfig,
  CellStyleObject,
  RowClassNameConfig,
  RowClassRules,
  RowFormatConfig,
  RowStyleConfig,
} from "./grid/conditional-format";
export { createGrid, GridConfigError } from "./grid/create-grid";
export type { GridLifecycleStatus, LifecycleApi } from "./lifecycle/lifecycle";
export { defaultFormatValue } from "./grid/default-format-value";
export {
  BMESH_MESSAGE_KEYS,
  cellEditingMessages,
  copyMessages,
  defaultMessages,
  draftMessages,
  fieldMessages,
  rowEditingMessages,
} from "./i18n/messages";
export type { TotalsMessageKey } from "./i18n/messages";
export type {
  BMeshMessageKey,
  BMeshMessages,
  BMeshMessageValue,
  CldrVariantRecord,
} from "./i18n/messages";
export { formatMessage, formatTotalsMessage, resolveMessage } from "./i18n/resolve-message";
export type { MessageParams } from "./i18n/resolve-message";
export { buildCsv } from "./export/build-csv";
export type { BuildCsvInput, CsvBuilderOptions } from "./export/build-csv";
export { cellText } from "./export/cell-text";
export type { OutputType } from "./export/cell-text";
export { sanitizeFormula } from "./export/sanitize-formula";
export { blockExport } from "./export/block-export";
export { exportFormatsOf } from "./export/export-formats";
export { readCells } from "./export/read-cells";
export type { ReadCellsOptions, ReadCellsResult } from "./export/read-cells";
export { COPIED_TYPE, isCopiedCells, pastedCell, splitCopied } from "./export/copied-text";
export type { BlockExportOptions } from "./export/block-export";
export type { CopyCellsOptions, CopyCellsResult, CopyOutcome } from "./export/copy-model";
export type { GridDiagnosticEvent } from "./grid/diagnostic";
export type {
  DevWarning,
  DiagnosticsApi,
  DiagnosticsCounters,
  FetchDiagnostic,
  FetchOutcome,
  FetchPriority,
  FetchReason,
  FetchReasonKind,
  LifecycleDiagnostic,
  PathKey,
  QueryFacet,
} from "./diagnostics/fetch-reason";
export { FETCH_REASON_KINDS } from "./diagnostics/fetch-reason";
export type {
  AggregationsChangeEvent,
  CellContextMenuEvent,
  ContextMenuAnchor,
  DetailExpansionChangeEvent,
  GroupByChangeEvent,
  GroupExpansionChangeEvent,
  GridScrollEvent,
  GridWarningEvent,
  HeaderContextMenuEvent,
  KeyModifiers,
  ColumnsChangeEvent,
  ColumnsChangeOrigin,
  LiveBackpressureEvent,
  Observable,
  RowClickEvent,
  RowContextMenuEvent,
  RowFocusEvent,
  CellRangesChangeEvent,
  SelectionChangeEvent,
  SelectionNarrowedEvent,
  RangeSelectEvent,
  SelectionPrunedEvent,
  SortChangeEvent,
} from "./grid/events";
export type {
  ApiExtension,
  ApplyStateOptions,
  CreateGridOptions,
  ExportContentBuilder,
  ExportContentInput,
  ExportDataOptions,
  ExportResult,
  FilterChangeOptions,
  GridApi,
  RefreshOptions,
  TextAmounts,
} from "./grid/grid-api";
export type {
  ClearableGridStatePatch,
  InitialGridState,
  GridState,
  GridStateV3,
  PersistedGridState,
  SavedGridState,
} from "./grid/grid-state";
export type {
  DraftsState,
  GridSnapshot,
  PendingFocusRequest,
  PendingScrollRequest,
  ScrollToRowOptions,
} from "./grid/grid-snapshot";
export type { GridQueryState, LastGoodSnapshot } from "./grid/grid-state-machine";
export { buildGroupScopeFilter, remainingGroupClauses } from "./grid/group-scope";
export {
  canonicalQueryKey,
  rowBlockKey,
  type CanonicalKeyScope,
  type CanonicalQueryKeyOptions,
} from "./query/canonical-key";
export { getChildRowId, getRenderRowId } from "./grid/render-row";
export type {
  ChildRenderRow,
  DataRenderRow,
  TreeInfo,
  DetailRenderRow,
  GroupRenderRow,
  PlaceholderRenderRow,
  RenderRow,
  RenderRowMetrics,
} from "./grid/render-row";
export { createDefaultScheduler } from "./grid/scheduler";
export type { Scheduler } from "./grid/scheduler";
export { cycleSort } from "./grid/sort-cycle";
export type { SortCycleOptions } from "./grid/sort-cycle";
export {
  DEFAULT_STATE_PROJECTION,
  MAX_SERIALIZED_STATE_LENGTH,
  deserializeState,
  getDefaultState,
  serializeState,
  stateEquals,
} from "./grid/state-codec";
export type { SerializeStateOptions, StateFieldKey } from "./grid/state-codec";
export type { ViewportState } from "./grid/viewport";
export {
  VIEW_FACETS,
  decodeViewState,
  diffViewState,
  encodeViewState,
  viewToStore,
} from "./view-state/view-state";
export type {
  AppliedView,
  ApplyViewStateOptions,
  ColumnWidth,
  DroppedRef,
  SerializedFilterExpr,
  ViewDensity,
  ViewFacet,
  ViewState,
  ViewStateChange,
  ViewStateListener,
} from "./view-state/view-state";
export {
  VIEW_STRING_MAX_LENGTH,
  VIEW_TOKEN_MAX_LENGTH,
  composeViewString,
  decodeViewToken,
  encodeViewToken,
  parseViewString,
} from "./view-state/view-token";
export type { ViewTokenContext } from "./view-state/view-token";
export { InMemoryAdapter } from "./in-memory-adapter/in-memory-adapter";
export type { InMemoryAdapterOptions, NullSortPolicy } from "./in-memory-adapter/in-memory-adapter";
export type {
  LastChange,
  LivePatch,
  Patch,
  PatchChangeDirection,
  PatchObserver,
  PatchOrigin,
} from "./live/patch";
export type { CellRef, FocusedCell, RangeSelection } from "./selection/selection";
export { Sel, triState, unionSelections } from "./selection/sel";
export { toggleGroupSelection } from "./selection/group-selection";
export { canSelectAllMatching, canSelectGroups } from "./selection/selection-host";
export { materialiseSelection } from "./selection/materialise";
export { cancelRange, rangeEndpoint, resolveRange, selectRange } from "./selection/range-resolver";
export type {
  RangeCapReason,
  RangeEndpoint,
  RangeResult,
  ResolveRangeOptions,
} from "./selection/range-resolver";
export type { MaterialiseOptions, MaterialiseResult } from "./selection/materialise";
export { getSelectionSummary, peekSelectionSummary } from "./selection/selection-summary";
export type { SelectionSummaryOptions } from "./selection/selection-summary";
export { library as defaultSelectionPolicy } from "./selection/sel";
export { scopedSelection } from "./selection/selection-store";
export type {
  SelectionCount,
  SelectionModel,
  SelectRowsOptions,
} from "./selection/selection-store";
export type {
  GroupRule,
  QueryScope,
  Selection,
  SelectionDroppedPart,
  SelectionGroupNode,
  SelectionIdEntry,
  SelectionIdRef,
  SelectionPolicy,
  SelectionPolicyFacet,
  SelectionQueryChangeResult,
  SelectionQueryMode,
  SelectionRangeInput,
  SelectionRangeLayer,
  SelectionUnion,
  SerializedSelection,
  TriState,
} from "./selection/sel";
export {
  ancestorOrSelfKeys,
  decodePathKey,
  encodePathKey,
  isAncestorKey,
  isSameOrAncestorKey,
  parentPathKey,
  pathKeyDepth,
  ROOT_PATH_KEY,
} from "./group-tree/path-key";
export type { GroupKey, GroupPath } from "./group-tree/path-key";
/** What the public types name of the group tree. `NodeStatus` is exported as `GroupTreeNodeStatus`. */
export { compareGroupKeys } from "./group-tree/group-tree";
export type {
  ExpansionDefault,
  GroupUpdatePatch,
  NodeStatus as GroupTreeNodeStatus,
} from "./group-tree/group-tree";
export { createRequestScheduler, SchedulerCancelledError } from "./fetch/request-scheduler";
export type { RequestScheduler, ScheduleOptions } from "./fetch/request-scheduler";
/** The policy that the `blockCache` option takes. */
export { DEFAULT_BLOCK_CACHE_POLICY } from "./fetch/block-cache";
export type { BlockCachePolicy } from "./fetch/block-cache";
/** Geometry host (§7.8): the shell attaches DOM measurements; rects derive from grid state. */
export { geometryOf } from "./geometry/geometry-host";
export type {
  GeometryHost,
  GeometryMeasurements,
  GeometryProvider,
  GridGeometryApi,
  GridLayout,
  GridRect,
} from "./geometry/geometry-host";
/** Density and look host (§8.15, D-26): runtime row height and look options, 0 fetches. */
export { defaultHeaderHeight, densityOf } from "./view/density";
export type {
  DensityHost,
  DensityOption,
  DensityValue,
  LookLines,
  LookValue,
  ResolvedDensity,
} from "./view/density";
export type { RowState } from "./store/row-state";
/** Interaction policy and open row (§7.7, §8.17, D-22); attached from outside like geometry. */
export {
  DEFAULT_INTERACTION_OPTIONS,
  DEFAULT_INTERACTIVE_SELECTOR,
} from "./interaction/interaction-options";
export type {
  ContextMenuSelectionPolicy,
  EscapePolicy,
  InteractionOptions,
  ResolvedInteractionOptions,
  RowClickPolicy,
} from "./interaction/interaction-options";
export { interactionOf } from "./interaction/open-row";
export { trackOpenRow } from "./interaction/track-open-row";
export type { OpenRowModel, RowRemovedEvent } from "./interaction/track-open-row";
export type {
  CellActivateEvent,
  EditRejectedEvent,
  InteractionEventsHost,
  InteractionHost,
  OpenRowApi,
  OpenRowEvent,
  OpenRowSource,
  RowDoubleClickEvent,
} from "./interaction/open-row";
/** Editing render seams (§7.16): the single-writer cell edit state and the one `canEdit` gate. */
export { editSeamsOf } from "./editing/edit-seams";
export type {
  CellEditState,
  EditController,
  EditPhase,
  EditRejectReason,
  EditSeams,
  EditSeamsRuntime,
  EditTrigger,
} from "./editing/edit-seams";
export { viewState } from "./view-state/view-state-controller";
export type { ViewDefaults, ViewStateOptions } from "./view-state/view-state-controller";
export type { AutoWidthOptions } from "./view-state/auto-width";
export type { ViewStateModel } from "./view-state/view-state-model";
export { computeColumns } from "./in-memory-adapter/compute-columns";
export type { ColumnComputer, RowSource } from "./in-memory-adapter/compute-columns";
export { querySurface } from "./query/query-surface";
export type { QuerySurfaceOptions } from "./query/query-surface";
export type {
  ComputedColumnDef,
  FilterSlotOptions,
  FilterSlots,
  QueryParams,
  QuerySurfaceApi,
  QuerySurfaceModel,
} from "./query/query-surface-model";
export { childRows } from "./rows/child-rows";
export { keepOnTop } from "./rows/keep-on-top";
export type { KeepOnTopApi, KeepOnTopModel } from "./rows/keep-on-top-model";
/** Live changes that wait until the app shows them, for `createGrid({ live: deferredLive() })`. */
export { deferredLive } from "./live/deferred-live";
export type {
  HighlightOptions,
  LiveApi,
  LiveModel,
  LiveOptions,
  LiveState,
} from "./live/live-model";
export type { ChildRowsOptions } from "./rows/child-rows";
export type { ChildRowsApi, ChildRowsModel, ChildRowsState } from "./rows/child-rows-model";
export { totals } from "./totals/totals";
export { formatTotal } from "./totals/format-total";
export type { FormatTotalOptions } from "./totals/format-total";
export type { TotalsApi, TotalsModel, TotalsSpec, TotalsState } from "./totals/totals-model";
