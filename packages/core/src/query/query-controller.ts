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
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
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
import { GridConfigError } from "../grid/grid-config-error";
import type { FilterChangeOptions, GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { GridState } from "../grid/grid-state";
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
import type { ColumnValuesModule } from "../values/column-values";
import { canonicalRepr } from "../grid/query-key";
import { canonicalQueryKey, rowBlockKey } from "./canonical-key";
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
}

/** Input of `assign`: a silent, immediate replace of the whole query state but its surface. */
export interface QueryAssignInput<TRow> extends ResolvedQuery<TRow> {
  readonly programmaticFilter: FilterExpr<TRow> | undefined;
  readonly columnFilters: ColumnFiltersState | undefined;
}

export interface QueryAssignResult<TRow> {
  readonly prevKey: string;
  readonly nextKey: string;
  readonly prevViewQuery: ViewQueryState<TRow>;
  readonly facets: readonly QueryFacet[];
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
  /** `true` while a debounced change waits to commit. */
  hasPending(): boolean;
  /** The filter slots, search and params, pending ones included. */
  surface(): SurfaceState<TRow>;
  /** The search with its fields, pending or lowered into the filter. */
  search(): SearchSpec | undefined;
  /**
   * The query with the current slots, search, params and computed columns added, for `assign`. An
   * error when `target` (default: the grid as it is) cannot answer them.
   */
  resolve(
    vq: ViewQueryState<TRow>,
    target?: ResolveTarget<TRow>,
  ): AdapterResult<ResolvedQuery<TRow>>;
  /** The canonical row key of a view query (`validation` error for an invalid filter). */
  computeKey(vq: ViewQueryState<TRow>): AdapterResult<string>;
  /**
   * Silent, immediate replace of the whole state (applyState, setAdapter): cancels a pending
   * debounce. The caller owns the reset, the fetch and the events. Throws `GridConfigError` for
   * an invalid key (the caller validated first).
   */
  assign(next: QueryAssignInput<TRow>): QueryAssignResult<TRow>;
  emitColumnFilterWarnings(warnings: readonly ColumnFilterWarning[]): void;
  /** Emits the initial-state column-filter warnings, once (on the first start). */
  emitInitialWarnings(): void;
  clearInitialWarnings(): void;
}

export interface QueryControllerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly columns: Pick<
    ColumnValuesModule<TRow>,
    "columns" | "byId" | "knownIds" | "columnsState" | "normalizeFor"
  >;
  readonly surface?: QuerySurface<TRow> | undefined;
  /** The query region's frames and timers (the debounce). */
  readonly tasks: TaskScope;
  readonly initialState: GridState<TRow> | undefined;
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

export const createQueryController = <TRow>(
  deps: QueryControllerDeps<TRow>,
): GridQueryController<TRow> => {
  const { ctx, columns, initialState } = deps;
  const events = ctx.events;

  const computeKey = (vq: ViewQueryState<TRow>): AdapterResult<string> =>
    rowBlockKey(vq, !!vq.groupBy?.length);
  // The full canonical key (aggregations included): equal means the change is a true no-op.
  const fullKey = (vq: ViewQueryState<TRow>): string => {
    const k = canonicalQueryKey(vq, { for: "totals" });
    return k.ok ? k.value : "";
  };
  const keyOrThrow = (vq: ViewQueryState<TRow>): string => {
    const k = computeKey(vq);
    if (!k.ok) throw new GridConfigError(k.error);
    return k.value;
  };

  // ─── Initial state checks ─────────────────────────────────────────────────────
  // ADR-0011 / T0.1: an unknown columnFilter ref at the initialState RESTORE ingress rejects the
  // whole restore (no sub-predicate surgery) rather than dropping it — dropping a predicate
  // silently broadens a financial dataset. (Live column-schema drift after load still drops.)
  if (initialState?.columnFilters !== undefined) {
    const knownInitialIds = columns.knownIds();
    const unknown = Object.keys(initialState.columnFilters).find((id) => !knownInitialIds.has(id));
    if (unknown !== undefined) {
      throw new GridConfigError(
        gridError("validation", `Saved state references unknown column "${unknown}".`),
      );
    }
  }
  const initialFilterProcess = processColumnFilters({
    columnFilters: initialState?.columnFilters,
    programmaticFilter: initialState?.filter,
    columns: columns.columns(),
    capabilities: ctx.capabilities(),
  });
  if (!initialFilterProcess.ok) throw new GridConfigError(initialFilterProcess.error);
  let pendingInitialWarnings: readonly ColumnFilterWarning[] = initialFilterProcess.value.warnings;
  /** Without a query surface the query is what it is given. */
  const resolveWith = (
    vq: ViewQueryState<TRow>,
    surface: SurfaceState<TRow> | undefined,
    base?: ViewQuery<TRow>,
    target?: ResolveTarget<TRow>,
  ): AdapterResult<ResolvedQuery<TRow>> =>
    deps.surface && surface
      ? deps.surface.resolve(vq, surface, base, target)
      : ok({ viewQuery: vq, facets: vq });
  const initialQuery = resolveWith(
    viewFacets({ ...initialState, filter: initialFilterProcess.value.filter }),
    deps.surface?.initial,
  );
  if (!initialQuery.ok) throw new GridConfigError(initialQuery.error);

  let committedState: QueryState<TRow> = {
    programmaticFilter: initialState?.filter,
    columnFilters: initialFilterProcess.value.columnFilters,
    surface: deps.surface?.initial,
    ...initialQuery.value,
    key: keyOrThrow(initialQuery.value.viewQuery),
  };
  /** `=== committedState` when nothing is pending. */
  let desiredState: QueryState<TRow> = committedState;
  let pendingCancel: (() => void) | undefined;

  const changedFacets = (
    { viewQuery: prev, facets: before }: QueryState<TRow>,
    { viewQuery: next, facets: after }: QueryState<TRow>,
  ): QueryFacet[] => {
    const facets: QueryFacet[] = [];
    if (!filtersCanonicallyEqual(before.filter, after.filter)) facets.push("filter");
    const differs = (a: unknown, b: unknown): boolean =>
      canonicalRepr(a ?? null) !== canonicalRepr(b ?? null);
    if (differs(before.search, after.search)) facets.push("search");
    if (differs(prev.params, next.params)) facets.push("params");
    if (differs(prev.computedColumns, next.computedColumns)) facets.push("computedColumns");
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

  /** Commits the desired state. A committed key change resets the data and demands one plan. */
  const commit = (): boolean => {
    cancelPending();
    if (desiredState === committedState) return false;
    const prev = committedState;
    committedState = desiredState;
    if (prev.key === committedState.key) return false; // canonically equal: no fetch
    const facets = changedFacets(prev, committedState);
    ctx.diagnostics.bumpEpoch();
    deps.fetch.noteReason({ kind: "query-changed", facets });
    deps.selection.onQueryCommitted({
      prevKey: prev.key,
      nextKey: committedState.key,
      facets,
      // The search and the params decide which rows match, as the filter does.
      filterChanged: facets.some((f) => f === "filter" || f === "search" || f === "params"),
    });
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
      selection: { kind: "explicit", rowIds: [] },
    });
    const verify = columns.normalizeFor(ctx.schema(), refs);
    if (!verify.ok) return err(verify.error);
    return ok(undefined);
  };

  const change = (
    input: SetViewQueryInput<TRow>,
    o: { debounceMs: number },
  ): AdapterResult<void> => {
    if (deps.isDestroyed()) return destroyedErr();
    const base = desiredState;
    const nextProgrammaticFilter = input.hasProgrammaticFilter
      ? input.programmaticFilter
      : base.programmaticFilter;
    const nextColumnFilters = input.hasColumnFilters ? input.columnFilters : base.columnFilters;
    const processed = processColumnFilters({
      columnFilters: nextColumnFilters,
      programmaticFilter: nextProgrammaticFilter,
      columns: columns.columns(),
      capabilities: ctx.capabilities(),
    });
    if (!processed.ok) return processed;

    const nextSurface = input.surface ?? base.surface;
    const resolved = resolveWith(
      viewFacets({
        filter: processed.value.filter,
        sort: input.hasSort ? input.sort : base.viewQuery.sort,
        groupBy: input.hasGroupBy ? input.groupBy : base.viewQuery.groupBy,
        aggregations: input.hasAggregations ? input.aggregations : base.viewQuery.aggregations,
      }),
      nextSurface,
      base.viewQuery,
    );
    if (!resolved.ok) return resolved;
    const nextViewQuery: ViewQueryState<TRow> = resolved.value.viewQuery;

    const validation = validateViewQueryRefs(nextViewQuery);
    if (!validation.ok) return validation;
    const nextKey = computeKey(nextViewQuery);
    if (!nextKey.ok) return err(nextKey.error);

    const nextStoredColumnFilters = processed.value.columnFilters;
    const columnFiltersChanged = !columnFiltersEqual(nextStoredColumnFilters, base.columnFilters);
    const facetsChanged = fullKey(nextViewQuery) !== fullKey(base.viewQuery);
    if (
      typeof process !== "undefined" &&
      process.env.NODE_ENV !== "production" &&
      touchesFacet(input, base) &&
      !facetsChanged &&
      !columnFiltersChanged
    ) {
      ctx.diagnostics.warn({ kind: "no-op-query-change", queryKey: nextKey.value });
    }
    desiredState = {
      programmaticFilter: nextProgrammaticFilter,
      columnFilters: nextStoredColumnFilters,
      surface: nextSurface,
      ...resolved.value,
      key: nextKey.value,
    };
    emitColumnFilterWarnings(processed.value.warnings);
    if (columnFiltersChanged) publishColumnFilters(nextStoredColumnFilters);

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

  const assign = (next: QueryAssignInput<TRow>): QueryAssignResult<TRow> => {
    cancelPending();
    const prev = committedState;
    const key = keyOrThrow(next.viewQuery);
    committedState = {
      programmaticFilter: next.programmaticFilter,
      columnFilters: next.columnFilters,
      surface: desiredState.surface,
      viewQuery: next.viewQuery,
      facets: next.facets,
      key,
    };
    desiredState = committedState;
    return {
      prevKey: prev.key,
      nextKey: key,
      prevViewQuery: prev.viewQuery,
      facets: changedFacets(prev, committedState),
    };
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
          if (!column) return err(gridError("validation", `Column "${columnId}" does not exist.`));
          const operators = getColumnFilterOperators({ column, capabilities: ctx.capabilities() });
          if (!operators.includes(normalizedModel.op)) {
            return err(
              gridError(
                "validation",
                `Column filter operator "${normalizedModel.op}" is not supported for column "${columnId}".`,
              ),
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

  return {
    api,
    committed: () => committedState.viewQuery as ViewQuery<TRow> & ViewQueryState<TRow>,
    desired: () => desiredState.viewQuery as ViewQuery<TRow> & ViewQueryState<TRow>,
    rowKey: () => committedState.key,
    isGrouped: () => !!committedState.viewQuery.groupBy?.length,
    toQuery,
    surface: () => desiredState.surface!,
    search: () => desiredState.facets.search,
    resolve: (vq, target) => resolveWith(vq, desiredState.surface, desiredState.viewQuery, target),
    // The latest requested values (pending included): what `getState` persists.
    programmaticFilter: () => desiredState.programmaticFilter,
    columnFilters: () => desiredState.columnFilters,
    change,
    flush: () => void commit(),
    hasPending: () => desiredState !== committedState,
    computeKey,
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
    reset() {},
    dispose() {
      cancelPending();
    },
  };
};
