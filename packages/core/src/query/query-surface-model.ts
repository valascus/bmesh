/**
 * The query surface as an option (master plan §7.11, D-16, D-17): what
 * `createGrid({ querySurface })` receives and what the rest of the grid asks of it. A grid without
 * the option bundles only this file.
 */
import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, type AdapterResult } from "../adapter/errors";
import type {
  ComputedColumnRequest,
  FilterExpr,
  FilterSlotName,
  JsonValue,
  SearchSpec,
} from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { FilterChangeOptions } from "../grid/grid-api";
import type { GridContext, QueryController, ViewQuery } from "../grid/internal/seams";
import type { ColumnValuesModule } from "../values/column-values";
import type { ExtractedStateRefs } from "./state-refs";

/** A computed column given at run time: what the server evaluates, and its header. */
export interface ComputedColumnDef extends ComputedColumnRequest {
  /** Default: the header of the adapter's column with this id, or else the id. */
  readonly header?: string;
}

export type QueryParams = Readonly<Record<string, JsonValue>>;
export type FilterSlots<TRow> = Readonly<Record<string, FilterExpr<TRow>>>;

/**
 * Search, filter slots, params and computed columns. Every setter returns a `validation` error
 * without the `querySurface` option. Changes of one turn are one request, and a change that leaves
 * the query as it is asks for nothing.
 */
export interface QuerySurfaceApi<TRow> {
  /**
   * Searches the searchable columns, visible or hidden, once the text has stopped changing for
   * `searchDebounceMs`. The text is trimmed; empty text ends the search. Not part of any saved state.
   */
  setSearch(text: string): AdapterResult<void>;
  /** The search as last set, also while it waits for the debounce. */
  getSearch(): SearchSpec | undefined;
  /** Commits what waits for a debounce (the search, filter editors) now, e.g. on Enter. */
  flushQuery(): AdapterResult<void>;
  /**
   * Sets one named part of the filter; `undefined` clears it. All parts are ANDed, with each other,
   * with `setFilter` and with the column filters. Commits immediately; `{ debounce: true }` waits
   * `filterDebounceMs`. `view` (the column filters) and `search` have setters of their own.
   */
  setFilterSlot(
    name: FilterSlotName,
    filter: FilterExpr<TRow> | undefined,
    options?: FilterChangeOptions,
  ): AdapterResult<void>;
  /** The slots that `setFilterSlot` filled. The same object until one changes. */
  getFilterSlots(): FilterSlots<TRow>;
  /** Whether the adapter can evaluate this filter: its fields, operators and column types. */
  validateFilter(filter: FilterExpr<TRow>): AdapterResult<void>;
  /** Replaces the parameters that shape the query beside the filter; `{}` clears them. */
  setParams(params: QueryParams): AdapterResult<void>;
  getParams(): QueryParams | undefined;
  /**
   * Replaces the computed columns: the grid shows them as columns, and requests those that are
   * visible or used by the query. A column that a sort, filter or group uses cannot be removed.
   */
  setComputedColumns(columns: readonly ComputedColumnDef[]): AdapterResult<void>;
}

/** What the setters write. Part of the query state, so a debounced change is all or nothing. */
export interface SurfaceState<TRow> {
  readonly slots: FilterSlots<TRow>;
  /** Trimmed; empty means no search. */
  readonly text: string;
  readonly params?: QueryParams | undefined;
}

export interface ResolvedQuery<TRow> {
  readonly viewQuery: ViewQuery<TRow>;
  /** The filter and the search as facets of their own, also when the search was lowered. */
  readonly facets: Pick<ViewQuery<TRow>, "filter" | "search">;
}

/** What a query is resolved against, when that is not the grid as it is now. */
export interface ResolveTarget<TRow> {
  readonly schema?: readonly ColumnDef<TRow>[];
  readonly capabilities?: AdapterCapabilities;
  readonly local?: boolean;
  readonly hidden?: readonly string[];
}

export interface QuerySurface<TRow> {
  readonly api: QuerySurfaceApi<TRow>;
  readonly initial: SurfaceState<TRow>;
  /** The columns of an adapter with the computed columns merged in; an error if they do not fit. */
  schemaFor(
    columns: readonly ColumnDef<TRow>[],
    capabilities: AdapterCapabilities,
  ): AdapterResult<readonly ColumnDef<TRow>[]>;
  /** The merged columns of the current adapter. The same array until they change. */
  schema(): readonly ColumnDef<TRow>[];
  /** Adds the slots, search, params and computed columns to a view query; `base` is the one before. */
  resolve(
    query: ViewQuery<TRow>,
    state: SurfaceState<TRow>,
    base?: ViewQuery<TRow>,
    target?: ResolveTarget<TRow>,
  ): AdapterResult<ResolvedQuery<TRow>>;
}

export interface QuerySurfaceDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "adapter" | "capabilities" | "events" | "isLive">;
  readonly filterDebounceMs: number;
  /** Late-bound: both are made with the surface. */
  columns(): Pick<
    ColumnValuesModule<TRow>,
    "columns" | "columnsState" | "normalizeFor" | "validateVisible" | "commit"
  >;
  query(): Pick<QueryController<TRow>, "change" | "desired" | "flush"> & {
    surface(): SurfaceState<TRow>;
    search(): SearchSpec | undefined;
  };
  /** The columns that the sort, filters, groups and aggregations use. */
  stateRefs(): ExtractedStateRefs;
  /** Publishes the layout of the current columns. */
  columnsReplaced(): void;
  isDestroyed(): boolean;
}

/** The query surface of a grid; made by `querySurface()`. */
export interface QuerySurfaceModel<TRow> {
  create(deps: QuerySurfaceDeps<TRow>): QuerySurface<TRow>;
}

const refused = (): AdapterResult<void> =>
  err(gridError("validation", "Pass `querySurface: querySurface()` to createGrid for this."));
const NO_SLOTS = {};

/** The methods of a grid without the option. */
export const noQuerySurfaceApi: QuerySurfaceApi<never> = {
  setSearch: refused,
  getSearch: () => undefined,
  flushQuery: refused,
  setFilterSlot: refused,
  getFilterSlots: () => NO_SLOTS,
  validateFilter: refused,
  setParams: refused,
  getParams: () => undefined,
  setComputedColumns: refused,
};
