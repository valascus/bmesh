/**
 * The query surface as an option (master plan §7.11, D-16, D-17): what
 * `createGrid({ querySurface })` receives and what the rest of the grid asks of it. A grid without
 * the option bundles only this file.
 */
import type { Adapter } from "../adapter/adapter";
import type { AdapterResult, GridError } from "../adapter/errors";
import type {
  ComputedColumnRequest,
  FilterExpr,
  FilterSlotName,
  JsonValue,
  SearchSpec,
} from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import type { FilterChangeOptions, GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { refuses } from "../grid/internal/missing-option";
import type { GridContext, QueryController, ViewQuery } from "../grid/internal/seams";
import type { ColumnValuesModule } from "../values/column-values";
import type { QueryMisfit } from "./check-query";

/** A computed column given at run time: what the server evaluates, and its header. */
export interface ComputedColumnDef extends ComputedColumnRequest {
  /** Default: the header of the adapter's column with this id, or else the id. */
  readonly header?: string;
  /** Whether rows can be grouped by it. An amount and a `custom` column need `true`. */
  readonly groupable?: boolean;
}

export type QueryParams = Readonly<Record<string, JsonValue>>;
export type FilterSlots<TRow> = Readonly<Record<string, FilterExpr<TRow>>>;

export interface FilterSlotOptions extends FilterChangeOptions {
  /** `false`: views leave this `quick:*` slot out, and alone. Default true. */
  readonly persist?: boolean;
}

/**
 * Search, filter slots, params and computed columns. Every setter returns a `validation` error
 * without the `querySurface` option. Changes of one turn are one request, and a change that leaves
 * the query as it is asks for nothing.
 */
export interface QuerySurfaceApi<TRow> {
  /**
   * Searches the searchable columns, visible or hidden, once the text has stopped changing for
   * `searchDebounceMs`. The text is trimmed; empty text ends the search. Not part of any saved state.
   * The same text again, also in other capitals if the adapter's search ignores them, is no change.
   */
  setSearch(text: string): AdapterResult<void>;
  /** The search as last set, also while it waits for the debounce. */
  getSearch(): SearchSpec | undefined;
  /** Commits what waits for a debounce (the search, filter editors) now, e.g. on Enter. */
  flushQuery(): AdapterResult<void>;
  /**
   * Sets one named part of the filter; `undefined` clears it. All parts are ANDed, with each other,
   * with `setFilter` and with the column filters. Commits immediately; `{ debounce: true }` waits
   * `filterDebounceMs`. An equal filter again is no change, so an effect may set the same slot with
   * every render. `view` (the column filters) and `search` have setters of their own.
   */
  setFilterSlot(
    name: FilterSlotName,
    filter: FilterExpr<TRow> | undefined,
    options?: FilterSlotOptions,
  ): AdapterResult<void>;
  /** The slots that `setFilterSlot` filled. The same object until one changes. */
  getFilterSlots(): FilterSlots<TRow>;
  /** Whether the adapter can evaluate this filter: its fields, operators and column types. */
  validateFilter(filter: FilterExpr<TRow>): AdapterResult<void>;
  /** Replaces the parameters that shape the query beside the filter, with a copy; `{}` clears them. */
  setParams(params: QueryParams): AdapterResult<void>;
  getParams(): QueryParams | undefined;
  /**
   * Replaces the computed columns: the grid shows them as columns, and requests those that are
   * visible or used by the query. A column that a sort, filter, group or aggregation uses cannot be
   * removed, nor get a type that its filter does not fit.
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
  /** With a surface: the slots, search and params of it that the adapter can have. */
  readonly surface?: SurfaceState<TRow> | undefined;
  /** With a surface: the filter and the search as facets of their own, also when it was lowered. */
  readonly own?: Pick<ViewQuery<TRow>, "filter" | "search">;
}

export interface ResolveTarget<TRow> {
  readonly hidden: readonly string[];
  /** The adapter that is about to replace the current one. */
  readonly adapter?: Adapter<TRow>;
}

/** What a view reads and writes (master plan §8.3.1). */
export interface QuerySurfaceView<TRow> {
  /** Whether a saved slot has the form of a filter. */
  isFilter(filter: unknown): boolean;
  /**
   * The filter of a slot of a saved view, with its values typed as the columns have them. Undefined when
   * no view keeps this slot, or when the adapter or a column cannot filter so.
   */
  fit(name: string, filter: FilterExpr<TRow>): FilterExpr<TRow> | undefined;
  /** The slots that a view keeps: `user`, and `quick:*` unless it was set with `persist: false`. */
  slots(state: SurfaceState<TRow>): FilterSlots<TRow>;
  /** `state` with `slots` in place of those that a view keeps. */
  withSlots(state: SurfaceState<TRow>, slots: FilterSlots<TRow>): SurfaceState<TRow>;
  /** The computed columns given at run time; undefined for those of the adapter. */
  computed(): readonly ComputedColumnDef[] | undefined;
  /**
   * Puts these computed columns in the schema and asks for nothing: the query of the view follows, or
   * `undo`. `dropped`: ids that this adapter cannot have.
   */
  stage(defs: readonly ComputedColumnDef[] | undefined): {
    readonly dropped: readonly string[];
    undo(): void;
  };
}

export interface QuerySurface<TRow> {
  readonly view: QuerySurfaceView<TRow>;
  readonly api: QuerySurfaceApi<TRow>;
  readonly initial: SurfaceState<TRow>;
  /**
   * The columns of an adapter with the computed columns merged in: the same array until they change.
   * If they do not fit, its own columns; `resolve` then says what does not fit. `loaded`: only those
   * that the rows of the committed query have a value for.
   */
  schemaFor(adapter: Adapter<TRow>, loaded?: boolean): readonly ColumnDef<TRow>[];
  /** Why a selection scope cannot cover all matching rows of this query. */
  scopeError(query: ViewQuery<TRow>): GridError | undefined;
  /**
   * Adds the slots, search, params and computed columns to a view query. `base` is the committed one:
   * what does not change it leaves its computed columns alone. What `target` cannot have is left out and
   * goes to `misfits`; an error for what only the app may take away: params, a slot that is not the user's,
   * computed columns.
   */
  resolve(
    query: ViewQuery<TRow>,
    state: SurfaceState<TRow>,
    base: ViewQuery<TRow> | undefined,
    target: ResolveTarget<TRow>,
    misfits: QueryMisfit[],
  ): AdapterResult<ResolvedQuery<TRow>>;
  /** Which of the filter, search, params and computed columns differ. */
  changed(prev: ResolvedQuery<TRow>, next: ResolvedQuery<TRow>): QueryFacet[];
  /** Whether `next` can match other rows than `prev`. */
  matchesOther(prev: ResolvedQuery<TRow>, next: ResolvedQuery<TRow>): boolean;
}

/** The grid the surface belongs to; read when it is used, since it is made with the surface. */
export interface QuerySurfaceHost<TRow> {
  readonly api: Pick<GridApi<TRow>, "status" | "getState">;
  readonly columns: Pick<
    ColumnValuesModule<TRow>,
    "columns" | "columnsState" | "normalizeFor" | "validateVisible" | "commit" | "layout"
  >;
  readonly options: { readonly filterDebounceMs?: number };
  readonly query: Pick<
    QueryController<TRow>,
    "change" | "committed" | "desired" | "flush" | "programmaticFilter" | "columnFilters"
  > & {
    state(): {
      readonly surface: SurfaceState<TRow> | undefined;
      readonly own?: ResolvedQuery<TRow>["own"];
    };
  };
  readonly store: { update(updater: (s: GridSnapshot<TRow>) => GridSnapshot<TRow>): void };
}

/** The query surface of a grid; made by `querySurface()`. */
export interface QuerySurfaceModel<TRow> {
  /** Throws a `GridConfigError` for initial computed columns that do not fit the adapter. */
  create(
    ctx: Pick<GridContext<TRow>, "adapter" | "events" | "isLive">,
    host: () => QuerySurfaceHost<TRow>,
  ): QuerySurface<TRow>;
}

const refused = /* @__PURE__ */ refuses("querySurface");
const none = (): undefined => undefined;
const NO_SLOTS = {};

/** The methods of a grid without the option. */
export const noQuerySurfaceApi: QuerySurfaceApi<never> = {
  setSearch: refused,
  getSearch: none,
  flushQuery: refused,
  setFilterSlot: refused,
  getFilterSlots: () => NO_SLOTS,
  validateFilter: refused,
  setParams: refused,
  getParams: none,
  setComputedColumns: refused,
};
