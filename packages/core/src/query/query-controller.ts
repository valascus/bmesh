/**
 * Query controller (phase v2-01 §1 `query/query-controller.ts`, stream b2; master plan §6.4(b)).
 *
 * Owns the view query: the programmatic filter, the column filters, sort, groupBy and
 * aggregations, and the canonical row key. Only this module writes them.
 *
 * Semantics (§5 item 3):
 * - API calls commit immediately (§6.4(b)). Only input-driven changes are debounced: a filter
 *   editor passes `{ debounce: true }` to `setFilter`, `setColumnFilter` or
 *   `clearAllColumnFilters`, which then wait `filterDebounceMs`.
 * - A debounced change updates `desired()` only. Fetches, the row key and the projection read
 *   `committed()`, so a scroll during the debounce fetches the committed key, never the pending
 *   one.
 * - An immediate change, or `flush()`, commits every pending facet at once.
 * - Change detection uses the canonical key (`query/canonical-key.ts`). Row blocks use
 *   `rowBlockKey`, so aggregations are not part of a flat grid's key and `setAggregations` on a
 *   flat grid fetches no rows. A canonically equal change fetches nothing and raises the
 *   `no-op-query-change` dev warning (E-9, T-FD-10).
 * - A committed key change notes one `query-changed` reason with its facets and demands a plan:
 *   the fetch scheduler merges every reason of a frame into one plan (E-8, T-FD-09).
 */
import { viewFacets } from "./view-facets";
import { err, gridError, invalid, ok, type AdapterResult } from "../adapter/errors";
import type {
  AggregationClause,
  FilterExpr,
  GroupClause,
  Query,
  SearchSpec,
  SortClause,
} from "../adapter/query";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import {
  getColumnFilterOperators,
  normalizeColumnFilterModel,
  type ColumnFilterModel,
  type ColumnFiltersState,
} from "../filtering/column-filter-model";
import { processColumnFilters, type ColumnFilterWarning } from "../filtering/column-filter-process";
import type { NormalizedColumn } from "../grid/column-overlay";
import { valueOrThrow } from "../grid/grid-config-error";
import type { FilterChangeOptions, GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { SavedGridState } from "../grid/grid-state";
import { validateAggregations, validateGroupBy } from "../grid/group-validation";
import {
  aggregationClausesEqual,
  columnFiltersEqual,
  filtersCanonicallyEqual,
  groupClausesEqual,
  sortClausesEqual,
} from "../grid/internal/equality";
import type {
  ApiFragment,
  FetchScheduler,
  GridContext,
  QueryCommit,
  QueryController,
  SetViewQueryInput,
  TaskScope,
  ViewQuery,
} from "../grid/internal/seams";
import { queryNames, type QueryNames } from "../live/names-field";
import { EMPTY_SELECTION_STATE } from "../selection/sel";
import type { ColumnValuesModule } from "../values/column-values";
import { queryKeyOf } from "./canonical-key";
import type {
  QuerySurface,
  ResolvedQuery,
  ResolveTarget,
  SurfaceState,
} from "./query-surface-model";
import { extractStateRefs } from "./state-refs";

/** The view-query facets the grid tracks today. */
export interface ViewQueryState<TRow> {
  filter?: FilterExpr<TRow>;
  sort?: readonly SortClause<TRow>[];
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
  search?: SearchSpec;
  params?: NonNullable<Query<TRow>["params"]>;
  computedColumns?: NonNullable<Query<TRow>["computedColumns"]>;
}

/** A full query state: the raw filter inputs, the processed view query and its row key. */
interface QueryState<TRow> extends ResolvedQuery<TRow> {
  readonly programmaticFilter: FilterExpr<TRow> | undefined;
  readonly columnFilters: ColumnFiltersState | undefined;
  readonly surface: SurfaceState<TRow> | undefined;
  readonly key: string;
  readonly names: QueryNames;
}

/** A whole query: made by `prepare`, which refuses one that has no key; input of `assign`. */
export interface QueryAssignInput<TRow> extends ResolvedQuery<TRow>, FilterInputs<TRow> {
  readonly surface: SurfaceState<TRow> | undefined;
  readonly key: string;
  readonly names: QueryNames;
}

export interface FilterInputs<TRow> {
  readonly programmaticFilter: FilterExpr<TRow> | undefined;
  readonly columnFilters: ColumnFiltersState | undefined;
}

export interface PreparedQuery<TRow> extends QueryAssignInput<TRow> {
  readonly warnings: readonly ColumnFilterWarning[];
}

/** What a query is prepared for, where that is not the grid as it is. */
export interface PrepareTarget<TRow> extends Partial<ResolveTarget<TRow>> {
  readonly columns?: readonly NormalizedColumn<TRow>[];
  /** Default: as it is, pending changes included. */
  readonly state?: SurfaceState<TRow> | undefined;
}

export type QuerySetterKeys =
  | "setFilter"
  | "setColumnFilter"
  | "clearAllColumnFilters"
  | "getEffectiveFilterOperators"
  | "getEffectiveFilter"
  | "setSort"
  | "setGroupBy"
  | "setAggregations";

export interface GridQueryController<TRow>
  extends QueryController<TRow>, ApiFragment<TRow, QuerySetterKeys> {
  /** The view query including pending (debounced) facets; `getState` reads it. */
  desired(): ViewQueryState<TRow>;
  committed(): ViewQueryState<TRow>;
  /** The slots, search and params, and the search with its fields; pending or lowered ones included. */
  state(): {
    readonly surface: SurfaceState<TRow> | undefined;
    readonly own?: ResolvedQuery<TRow>["own"];
  };
  /**
   * A query from its filters and other facets, with what the surface adds, for `assign`. An error
   * when `target` (default: the grid as it is) cannot answer it.
   */
  prepare(
    filters: FilterInputs<TRow>,
    facets: ViewQueryState<TRow>,
    target?: PrepareTarget<TRow>,
  ): AdapterResult<PreparedQuery<TRow>>;
  /**
   * Silent, immediate replace of the whole state (applyState, setAdapter): cancels a pending
   * debounce. The caller owns the reset, the fetch and the events, and tells the selection.
   */
  assign(next: QueryAssignInput<TRow>): QueryCommit;
  emitColumnFilterWarnings(warnings: readonly ColumnFilterWarning[]): void;
  /** Emits the initial-state column-filter warnings, once (on the first start). */
  emitInitialWarnings(): void;
  clearInitialWarnings(): void;
  /** The initial state had column filters that were dropped: its query matches more than it says. */
  lostFilters(): boolean;
}

export interface QueryControllerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly columns: Pick<
    ColumnValuesModule<TRow>,
    "columns" | "byId" | "columnsState" | "normalizeFor"
  >;
  readonly surface?: QuerySurface<TRow> | undefined;
  /** The query region's frames and timers (the debounce). */
  readonly tasks: TaskScope;
  readonly initialState: SavedGridState<TRow> | undefined;
  readonly filterDebounceMs: number;
  readonly store: { update(updater: (s: GridSnapshot<TRow>) => GridSnapshot<TRow>): void };
  readonly fetch: Pick<FetchScheduler<TRow>, "noteReason" | "demand">;
  readonly selection: { onQueryCommitted(c: QueryCommit): void };
  readonly groupTree: {
    onGroupByChanged(
      prev?: readonly GroupClause<TRow>[],
      next?: readonly GroupClause<TRow>[],
    ): void;
  };
  /** The data reset of a committed key change: `resetData("query")` and the new query state. */
  resetForQuery(nextKey: string): void;
  isDestroyed(): boolean;
}

export const DEFAULT_FILTER_DEBOUNCE_MS = 150;

declare const process: { readonly env: Record<string, string | undefined> };

const destroyedErr = (): AdapterResult<void> =>
  err(gridError("lifecycle", "Grid has been destroyed."));

/** True when the input replaces a facet with a different object (a caller expected a change). */
const touchesFacet = <TRow>(input: SetViewQueryInput<TRow>, base: QueryState<TRow>): boolean =>
  input.surface !== undefined ||
  (input.hasProgrammaticFilter === true && input.programmaticFilter !== base.programmaticFilter) ||
  (input.hasColumnFilters === true && input.columnFilters !== base.columnFilters) ||
  (input.hasSort === true && input.sort !== base.viewQuery.sort) ||
  (input.hasGroupBy === true && input.groupBy !== base.viewQuery.groupBy) ||
  (input.hasAggregations === true && input.aggregations !== base.viewQuery.aggregations);

/** Of the warnings of a query: a dropped filter shows more rows, a dropped sort the same. */
export const isFilterLost = (warnings: readonly ColumnFilterWarning[]): boolean =>
  warnings.some(({ kind }) => kind !== "single-sort");

export const createQueryController = <TRow>(
  deps: QueryControllerDeps<TRow>,
): GridQueryController<TRow> => {
  const { ctx, columns, initialState } = deps;
  const events = ctx.events;

  const computeKey = (vq: ViewQueryState<TRow>): AdapterResult<string> =>
    queryKeyOf(vq, vq.groupBy?.length ? "groups" : "rows");
  // The full canonical key (aggregations included): equal means the change is a true no-op.
  const fullKey = (vq: ViewQueryState<TRow>): string => {
    const k = queryKeyOf(vq, "totals");
    return k.ok ? k.value : "";
  };

  // ─── Initial state checks ─────────────────────────────────────────────────────
  // ADR-0011 / T0.1: an unknown columnFilter ref at the initialState RESTORE ingress rejects the
  // whole restore (no sub-predicate surgery) rather than dropping it — dropping a predicate
  // silently broadens a financial dataset. (Live column-schema drift after load still drops.)
  if (initialState?.columnFilters !== undefined) {
    const unknown = Object.keys(initialState.columnFilters).find((id) => !columns.byId(id));
    if (unknown !== undefined) {
      valueOrThrow(invalid(`Saved state references unknown column "${unknown}".`));
    }
  }
  const { surface } = deps;
  let committedState!: QueryState<TRow>;
  /** `=== committedState` when nothing is pending. */
  let desiredState!: QueryState<TRow>;
  const prepare = (
    filters: FilterInputs<TRow>,
    facets: ViewQueryState<TRow>,
    target: PrepareTarget<TRow> = {},
  ): AdapterResult<PreparedQuery<TRow>> => {
    const { programmaticFilter } = filters;
    const { capabilities } = target.adapter ?? ctx.adapter();
    const processed = processColumnFilters({
      ...filters,
      columns: target.columns ?? columns.columns(),
      capabilities,
    });
    if (!processed.ok) return processed;
    const { filter, columnFilters, warnings } = processed.value;
    // An adapter that takes one sort gets the first, and what is lost is said (INV-5).
    const sort = capabilities.sorting.multi ? facets.sort : facets.sort?.slice(0, 1);
    const lost = facets.sort?.slice(sort!.length) ?? [];
    const state = target.state ?? desiredState?.surface;
    const viewQuery = viewFacets({ ...facets, sort, filter });
    // Without a query surface the query is what it is given.
    const resolved: AdapterResult<ResolvedQuery<TRow>> =
      surface?.resolve(viewQuery, state!, committedState?.viewQuery, {
        hidden: columns.columnsState().hidden,
        ...target,
      }) ?? ok({ viewQuery });
    if (!resolved.ok) return resolved;
    const key = computeKey(resolved.value.viewQuery);
    return key.ok
      ? ok({
          programmaticFilter,
          columnFilters,
          warnings: [
            ...warnings,
            ...lost.map(({ field }) => ({
              kind: "single-sort" as const,
              columnId: field,
              message: `The sort by "${field}" was dropped.`,
            })),
          ],
          surface: state,
          key: key.value,
          // As it was asked: a search that became a filter is still one.
          names: queryNames(
            { ...resolved.value.viewQuery, ...resolved.value.own },
            (target.adapter ?? ctx.adapter()).columns,
          ),
          ...resolved.value,
        })
      : key;
  };
  const initialQuery = valueOrThrow(
    prepare(
      {
        programmaticFilter: initialState?.filter,
        columnFilters: initialState?.columnFilters,
      },
      viewFacets({ ...initialState }),
      { state: surface?.initial },
    ),
  );
  let pendingInitialWarnings = initialQuery.warnings;
  committedState = initialQuery;
  desiredState = committedState;
  let pendingCancel: (() => void) | undefined;

  const changedFacets = (before: QueryState<TRow>, after: QueryState<TRow>): QueryFacet[] => {
    const { viewQuery: prev } = before;
    const { viewQuery: next } = after;
    const facets: QueryFacet[] = surface?.changed(before, after) ?? [];
    if (!surface && !filtersCanonicallyEqual(prev.filter, next.filter)) facets.push("filter");
    if (!sortClausesEqual(prev.sort, next.sort)) facets.push("sort");
    if (!groupClausesEqual(prev.groupBy, next.groupBy)) facets.push("groupBy");
    if (!aggregationClausesEqual(prev.aggregations, next.aggregations)) facets.push("aggregations");
    return facets;
  };

  const emitColumnFilterWarnings = (warnings: readonly ColumnFilterWarning[]): void => {
    for (const warning of warnings) {
      events.warning.emit({
        kind: "column-filter-dropped",
        columnId: warning.columnId,
        reason: warning.kind,
        message: warning.message,
      });
    }
  };

  const publishColumnFilters = (columnFilters: ColumnFiltersState | undefined): void => {
    deps.store.update((s) => {
      if (columnFilters === undefined) {
        const { columnFilters: _dropped, ...rest } = s;
        return rest as GridSnapshot<TRow>;
      }
      return { ...s, columnFilters };
    });
  };

  const cancelPending = (): void => {
    pendingCancel?.();
    pendingCancel = undefined;
  };

  /** What the committed state changed: the selection follows it, whoever made the change. */
  const changeFrom = (prev: QueryState<TRow>): QueryCommit => {
    const facets = changedFacets(prev, committedState);
    return {
      prevKey: prev.key,
      nextKey: committedState.key,
      facets,
      filterChanged: surface?.matchesOther(prev, committedState) ?? facets.includes("filter"),
    };
  };

  /** Commits the desired state. A committed key change resets the data and demands one plan. */
  const commit = (): boolean => {
    cancelPending();
    if (desiredState === committedState) return false;
    const prev = committedState;
    committedState = desiredState;
    if (prev.key === committedState.key) return false; // canonically equal: no fetch
    const change = changeFrom(prev);
    ctx.diagnostics.bumpEpoch();
    deps.fetch.noteReason({ kind: "query-changed", facets: change.facets });
    deps.selection.onQueryCommitted(change);
    deps.resetForQuery(committedState.key);
    deps.fetch.demand();
    return true;
  };

  const validateViewQueryRefs = (viewQuery: ViewQueryState<TRow>): AdapterResult<void> => {
    const refs = extractStateRefs<TRow>({
      version: 3,
      columns: columns.columnsState(),
      sort: [],
      ...viewFacets(viewQuery),
      expandedGroups: [],
      expandedDetail: [],
      selection: EMPTY_SELECTION_STATE,
    });
    const verify = columns.normalizeFor(ctx.schema(), refs);
    if (!verify.ok) return verify;
    return ok(undefined);
  };

  const change = (
    input: SetViewQueryInput<TRow>,
    o: { debounceMs: number },
  ): AdapterResult<void> => {
    if (deps.isDestroyed()) return destroyedErr();
    const base = desiredState;
    const prepared = prepare(
      {
        programmaticFilter: input.hasProgrammaticFilter
          ? input.programmaticFilter
          : base.programmaticFilter,
        columnFilters: input.hasColumnFilters ? input.columnFilters : base.columnFilters,
      },
      viewFacets({
        sort: input.hasSort ? input.sort : base.viewQuery.sort,
        groupBy: input.hasGroupBy ? input.groupBy : base.viewQuery.groupBy,
        aggregations: input.hasAggregations ? input.aggregations : base.viewQuery.aggregations,
      }),
      { state: input.surface },
    );
    if (!prepared.ok) return prepared;
    const next = prepared.value;

    const validation = validateViewQueryRefs(next.viewQuery);
    if (!validation.ok) return validation;

    const columnFiltersChanged = !columnFiltersEqual(next.columnFilters, base.columnFilters);
    const facetsChanged = fullKey(next.viewQuery) !== fullKey(base.viewQuery);
    if (
      typeof process !== "undefined" &&
      process.env.NODE_ENV !== "production" &&
      touchesFacet(input, base) &&
      !facetsChanged &&
      !columnFiltersChanged
    ) {
      ctx.diagnostics.warn({ kind: "no-op-query-change", queryKey: next.key });
    }
    desiredState = next;
    emitColumnFilterWarnings(next.warnings);
    if (columnFiltersChanged) publishColumnFilters(next.columnFilters);

    let published = columnFiltersChanged;
    if (o.debounceMs > 0) {
      cancelPending();
      pendingCancel = deps.tasks.after(o.debounceMs, () => {
        pendingCancel = undefined;
        commit();
      });
    } else if (commit()) {
      published = true;
    }
    // `getState` reads the desired state: a change the store has not published yet (a pending
    // debounced filter, aggregations on a flat grid, a slot with the filter of another slot) still
    // notifies grid subscribers once.
    if (!published && (facetsChanged || input.surface)) deps.store.update((s) => ({ ...s }));
    return ok(undefined);
  };

  const assign = (next: QueryAssignInput<TRow>): QueryCommit => {
    cancelPending();
    const prev = committedState;
    committedState = desiredState = next;
    return changeFrom(prev);
  };

  const toQuery: QueryController<TRow>["toQuery"] = (range) => ({
    range,
    ...viewFacets(committedState.viewQuery),
  });

  // ─── Setters api fragment ─────────────────────────────────────────────────────
  // `{ debounce: true }` is the input path (filter editors); an API call commits immediately.
  const filterDebounce = (o: FilterChangeOptions | undefined): { debounceMs: number } => ({
    debounceMs: o?.debounce === true ? deps.filterDebounceMs : 0,
  });

  const api: Pick<GridApi<TRow>, QuerySetterKeys> = {
    setFilter(filter, o) {
      return change({ programmaticFilter: filter, hasProgrammaticFilter: true }, filterDebounce(o));
    },
    setColumnFilter(columnId, model, o) {
      if (deps.isDestroyed()) return destroyedErr();
      const nextFilters: Record<string, ColumnFilterModel> = { ...desiredState.columnFilters };
      if (model === null) {
        delete nextFilters[columnId];
      } else {
        const normalizedModel = normalizeColumnFilterModel(model);
        if (normalizedModel) {
          const column = columns.byId(columnId);
          if (!column) return invalid(`Column "${columnId}" does not exist.`);
          const operators = getColumnFilterOperators({ column, capabilities: ctx.capabilities() });
          if (!operators.includes(normalizedModel.op)) {
            return invalid(
              `Column filter operator "${normalizedModel.op}" is not supported for column "${columnId}".`,
            );
          }
          nextFilters[columnId] = normalizedModel;
        } else delete nextFilters[columnId];
      }
      return change(
        {
          columnFilters: Object.keys(nextFilters).length > 0 ? nextFilters : undefined,
          hasColumnFilters: true,
        },
        filterDebounce(o),
      );
    },
    clearAllColumnFilters(o) {
      return change({ columnFilters: undefined, hasColumnFilters: true }, filterDebounce(o));
    },
    getEffectiveFilterOperators(columnId) {
      const column = columns.byId(columnId);
      if (!column) return [];
      return getColumnFilterOperators({ column, capabilities: ctx.capabilities() });
    },
    getEffectiveFilter() {
      // A pending debounced change is what the caller asked for: commit it first.
      if (!deps.isDestroyed()) commit();
      return committedState.viewQuery.filter;
    },
    setSort(sort) {
      const previousSort = desiredState.viewQuery.sort;
      const result = change({ sort, hasSort: true }, { debounceMs: 0 });
      if (result.ok && !sortClausesEqual(previousSort, committedState.viewQuery.sort)) {
        events.sortChange.emit({
          sort: committedState.viewQuery.sort,
          previousSort,
          source: "api",
        });
      }
      return result;
    },
    setGroupBy(groupBy) {
      if (deps.isDestroyed()) return destroyedErr();
      const validation = validateGroupBy(groupBy, ctx.schema(), ctx.capabilities().grouping);
      if (!validation.ok) return validation;
      const previousGroupBy = desiredState.viewQuery.groupBy;
      const result = change({ groupBy, hasGroupBy: true }, { debounceMs: 0 });
      if (result.ok && !groupClausesEqual(previousGroupBy, committedState.viewQuery.groupBy)) {
        deps.groupTree.onGroupByChanged(previousGroupBy, committedState.viewQuery.groupBy);
        events.groupByChange.emit({
          groupBy: committedState.viewQuery.groupBy,
          previousGroupBy,
          source: "api",
        });
      }
      return result;
    },
    setAggregations(aggregations) {
      if (deps.isDestroyed()) return destroyedErr();
      const validation = validateAggregations(
        aggregations,
        ctx.schema(),
        ctx.capabilities().aggregations,
      );
      if (!validation.ok) return validation;
      const previousAggregations = desiredState.viewQuery.aggregations;
      const result = change({ aggregations, hasAggregations: true }, { debounceMs: 0 });
      if (
        result.ok &&
        !aggregationClausesEqual(previousAggregations, committedState.viewQuery.aggregations)
      ) {
        events.aggregationsChange.emit({
          aggregations: committedState.viewQuery.aggregations,
          previousAggregations,
          source: "api",
        });
      }
      return result;
    },
  };

  // Sums change no row of a view, nor its place: `totals()` adds some to what it asks for.
  const isShown = (of: ViewQuery<TRow> | undefined): boolean =>
    !of ||
    valueOrThrow(
      computeKey({ ...of, aggregations: committedState.viewQuery.aggregations ?? [] }),
    ) === committedState.key;
  /** The last query that was asked about, the state then, and the answer. */
  let asked: readonly unknown[] = [];

  return {
    api,
    names: () => committedState.names,
    committed: () => committedState.viewQuery as ViewQuery<TRow> & ViewQueryState<TRow>,
    desired: () => desiredState.viewQuery as ViewQuery<TRow> & ViewQueryState<TRow>,
    rowKey: () => committedState.key,
    isGrouped: () => !!committedState.viewQuery.groupBy?.length,
    toQuery,
    state: () => desiredState,
    prepare,
    // The latest requested values (pending included): what `getState` persists.
    programmaticFilter: () => desiredState.programmaticFilter,
    columnFilters: () => desiredState.columnFilters,
    change,
    flush: () => void commit(),
    shows(of) {
      // An adapter names the same query with each push: its key is made once.
      if (of !== asked[0] || committedState !== asked[1]) {
        asked = [of, committedState, isShown(of)];
      }
      return asked[2] as boolean;
    },
    assign,
    emitColumnFilterWarnings,
    emitInitialWarnings() {
      const warnings = pendingInitialWarnings;
      pendingInitialWarnings = [];
      emitColumnFilterWarnings(warnings);
    },
    clearInitialWarnings() {
      pendingInitialWarnings = [];
    },
    lostFilters: () => isFilterLost(pendingInitialWarnings),
    dispose() {
      cancelPending();
    },
  };
};
