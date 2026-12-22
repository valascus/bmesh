/**
 * `applyState`, `getState` and `getDefaultState` (phase v2-01 §1 `query/apply-state.ts`, b2).
 *
 * `applyState` is an immediate change: it replaces the whole query state at once (a pending
 * debounced facet is committed with it, since `getState` reads the desired state) and produces at
 * most one `query-changed` plan.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ColumnFiltersState } from "../filtering/column-filter-model";
import { processColumnFilters } from "../filtering/column-filter-process";
import type { ApplyStateOptions, GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import {
  migrateGridState,
  type ClearableGridStatePatch,
  type GridState,
  type PersistedGridState,
} from "../grid/grid-state";
import { validateAggregations, validateGroupBy } from "../grid/group-validation";
import {
  aggregationClausesEqual,
  groupClausesEqual,
  selectionsEqual,
  sortClausesEqual,
  stringArraysEqual,
} from "../grid/internal/equality";
import type {
  FetchScheduler,
  GridContext,
  GroupExpansion,
  GroupTree,
  ResetKind,
} from "../grid/internal/seams";
import { getDefaultState as buildDefaultState } from "../grid/state-codec";
import type { LegacyProjection } from "../projection/projection";
import { deserializeSelection, serializeSelection } from "../selection/selection";
import type { LegacySelectionStore } from "../selection/selection-store";
import { startQueryState } from "../store/grid-store";
import type { ColumnValuesModule } from "../values/column-values";
import type { GridQueryController, ViewQueryState } from "./query-controller";
import { extractStateRefs, programmaticFilterFieldIds } from "./state-refs";

export interface ApplyStateDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly columns: ColumnValuesModule<TRow>;
  readonly query: GridQueryController<TRow>;
  readonly groupTree: Pick<GroupTree<TRow>, "expansion" | "assign" | "changed" | "emitIfChanged">;
  readonly projection: Pick<
    LegacyProjection<TRow>,
    | "expandedDetail"
    | "assignExpandedDetail"
    | "refresh"
    | "republish"
    | "pinnedTop"
    | "pinnedBottom"
  >;
  readonly selection: Pick<LegacySelectionStore<TRow>, "get" | "resolveRestored">;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (s: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  };
  readonly fetch: Pick<FetchScheduler<TRow>, "noteReason" | "demand">;
  /** The coordinated data reset (`resetData`); applyState keeps the live ledger. */
  resetData(kind: ResetKind, opts: { fromApplyState: true }): void;
  isDestroyed(): boolean;
}

/** The expand-all part of a state; absent keys stay absent. */
const expansionModeOf = (
  expansionDefaults: GroupExpansion["expansionDefaults"],
  collapsedGroups: GroupExpansion["collapsedGroups"],
): Omit<GroupExpansion, "expandedGroups"> => ({
  ...(expansionDefaults !== undefined ? { expansionDefaults } : {}),
  ...(collapsedGroups !== undefined ? { collapsedGroups } : {}),
});

export type ApplyStateKeys = "applyState" | "getState" | "getDefaultState";

export const createApplyState = <TRow>(
  deps: ApplyStateDeps<TRow>,
): { readonly api: Pick<GridApi<TRow>, ApplyStateKeys> } => {
  const { ctx, columns, query, groupTree, projection, selection, store } = deps;
  const events = ctx.events;

  const validateApplyState = (state: GridState<TRow>): AdapterResult<void> => {
    const groupValidation = validateGroupBy(
      state.groupBy,
      ctx.adapter().columns,
      ctx.capabilities().grouping,
    );
    if (!groupValidation.ok) return groupValidation;
    const aggregationValidation = validateAggregations(
      state.aggregations,
      ctx.adapter().columns,
      ctx.capabilities().aggregations,
    );
    if (!aggregationValidation.ok) return aggregationValidation;
    // An all-matching restore with a missing capability (or a mismatched filter) is NOT rejected
    // here: per design §5 Phase 12 edge c a state/URL restore must be resilient and auto-clears
    // the selection instead (`resolveRestored` below). `setSelection` remains a hard validation
    // reject because it is programmatic misuse.
    const refs = extractStateRefs(state);
    const verify = columns.normalizeFor(ctx.adapter().columns, refs);
    if (!verify.ok) return err(verify.error);
    const known = columns.knownIds();
    const unknown = (id: string): AdapterResult<void> =>
      err(gridError("validation", `Saved state references unknown column "${id}".`));
    const unknownSort = refs.sortIds.find((id) => !known.has(id));
    if (unknownSort !== undefined) return unknown(unknownSort);
    const unknownFilter = programmaticFilterFieldIds(state.filter).find((id) => !known.has(id));
    if (unknownFilter !== undefined) return unknown(unknownFilter);
    // ADR-0011 / T0.1: at the applyState/initialState RESTORE ingress, an unknown columnFilter
    // ref rejects the WHOLE apply — no sub-predicate surgery — under both 'error' and 'drop',
    // because silently dropping a predicate broadens a financial dataset. (Live/runtime
    // column-schema drift OUTSIDE applyState still drops-with-warning via processColumnFilters.)
    const unknownColumnFilter = Object.keys(state.columnFilters ?? {}).find((id) => !known.has(id));
    if (unknownColumnFilter !== undefined) return unknown(unknownColumnFilter);
    const visible = columns.validateVisible(state.columns);
    if (!visible.ok) return visible;
    return ok(undefined);
  };

  const mergePatch = (patch: ClearableGridStatePatch<TRow>, currentState: GridState<TRow>) => {
    const has = (key: keyof ClearableGridStatePatch<TRow>): boolean =>
      Object.prototype.hasOwnProperty.call(patch, key);

    // columns: top-level present clears all sub-keys; otherwise per-sub-key presence.
    const defaultColumns = columns.defaultState();
    let nextColumns = currentState.columns;
    if (has("columns")) {
      const cp = patch.columns;
      if (cp === undefined) {
        nextColumns = defaultColumns;
      } else {
        const hasSub = (k: keyof typeof cp): boolean => Object.prototype.hasOwnProperty.call(cp, k);
        nextColumns = {
          order: hasSub("order") ? (cp.order ?? defaultColumns.order) : currentState.columns.order,
          widths: hasSub("widths") ? (cp.widths ?? {}) : currentState.columns.widths,
          hidden: hasSub("hidden") ? (cp.hidden ?? []) : currentState.columns.hidden,
          pinned: hasSub("pinned") ? (cp.pinned ?? {}) : currentState.columns.pinned,
        };
      }
    }

    const effectiveState: GridState<TRow> = {
      version: 3,
      columns: nextColumns,
      sort: has("sort") ? (patch.sort ?? []) : currentState.sort,
      expandedGroups: has("expandedGroups")
        ? (patch.expandedGroups ?? [])
        : currentState.expandedGroups,
      ...expansionModeOf(
        has("expansionDefaults") ? patch.expansionDefaults : currentState.expansionDefaults,
        has("collapsedGroups") ? patch.collapsedGroups : currentState.collapsedGroups,
      ),
      expandedDetail: has("expandedDetail")
        ? (patch.expandedDetail ?? [])
        : currentState.expandedDetail,
      selection: has("selection")
        ? (patch.selection ?? { kind: "explicit", rowIds: [] })
        : currentState.selection,
    };
    if (has("filter")) {
      if (patch.filter !== undefined) effectiveState.filter = patch.filter;
    } else if (currentState.filter !== undefined) {
      effectiveState.filter = currentState.filter;
    }
    if (has("columnFilters")) {
      effectiveState.columnFilters = patch.columnFilters ?? {};
    } else if (currentState.columnFilters !== undefined) {
      effectiveState.columnFilters = currentState.columnFilters;
    }
    // Clearing Table (design §3 T0.1): present-with-undefined clears groupBy/aggregations to
    // [] (empty array), NOT undefined — matching the sort default above.
    if (has("groupBy")) {
      effectiveState.groupBy = patch.groupBy ?? [];
    } else if (currentState.groupBy !== undefined) {
      effectiveState.groupBy = currentState.groupBy;
    }
    if (has("aggregations")) {
      effectiveState.aggregations = patch.aggregations ?? [];
    } else if (currentState.aggregations !== undefined) {
      effectiveState.aggregations = currentState.aggregations;
    }
    return effectiveState;
  };

  const getState = (): GridState<TRow> => {
    const desired = query.desired();
    const result: GridState<TRow> = {
      version: 3,
      columns: columns.columnsState(),
      sort: desired.sort,
      ...groupTree.expansion(),
      expandedDetail: projection.expandedDetail(),
      selection: serializeSelection(store.getSnapshot().selection),
    };
    const programmaticFilter = query.programmaticFilter();
    const columnFilters = query.columnFilters();
    if (programmaticFilter !== undefined) result.filter = programmaticFilter;
    if (columnFilters !== undefined) result.columnFilters = columnFilters;
    if (desired.groupBy !== undefined) result.groupBy = desired.groupBy;
    if (desired.aggregations !== undefined) result.aggregations = desired.aggregations;
    return result;
  };

  const applyState = (
    state: PersistedGridState<TRow> | ClearableGridStatePatch<TRow>,
    opts?: ApplyStateOptions,
  ): AdapterResult<void> => {
    if (deps.isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
    const effectiveState: GridState<TRow> =
      opts?.partial === true
        ? mergePatch(state as ClearableGridStatePatch<TRow>, getState())
        : migrateGridState(state as PersistedGridState<TRow>);
    if (opts?.onUnknownRef === "drop") {
      const known = columns.knownIds();
      if (effectiveState.sort) {
        effectiveState.sort = effectiveState.sort.filter((c) =>
          known.has(c.field as unknown as string),
        );
      }
      if (effectiveState.groupBy) {
        effectiveState.groupBy = effectiveState.groupBy.filter((c) =>
          known.has(c.field as unknown as string),
        );
      }
      if (effectiveState.aggregations) {
        effectiveState.aggregations = effectiveState.aggregations.filter((c) =>
          c.field === undefined ? true : known.has(c.field as unknown as string),
        );
      }
    }
    const v = validateApplyState(effectiveState);
    if (!v.ok) return v;
    const processed = processColumnFilters({
      columnFilters: effectiveState.columnFilters,
      programmaticFilter: effectiveState.filter,
      columns: columns.columns(),
      capabilities: ctx.capabilities(),
    });
    if (!processed.ok) return processed;
    const previousSort = query.desired().sort;
    const previousGroupBy = query.desired().groupBy;
    const previousAggregations = query.desired().aggregations;
    const previousExpandedDetail = projection.expandedDetail();
    const previousSelection = selection.get();
    const previousColumns = columns.columnsState();
    columns.setColumnsState(effectiveState.columns);
    const nextViewQuery: ViewQueryState<TRow> = {};
    if (processed.value.filter !== undefined) nextViewQuery.filter = processed.value.filter;
    if (effectiveState.sort !== undefined) nextViewQuery.sort = effectiveState.sort;
    if (effectiveState.groupBy !== undefined) nextViewQuery.groupBy = effectiveState.groupBy;
    if (effectiveState.aggregations !== undefined) {
      nextViewQuery.aggregations = effectiveState.aggregations;
    }
    const commit = query.assign({
      programmaticFilter: effectiveState.filter,
      columnFilters: processed.value.columnFilters,
      viewQuery: nextViewQuery,
    });
    const nextColumnFilters: ColumnFiltersState | undefined = processed.value.columnFilters;
    const previousExpansion = groupTree.assign({
      expandedGroups: groupClausesEqual(previousGroupBy, query.committed().groupBy)
        ? [...effectiveState.expandedGroups]
        : [],
      ...expansionModeOf(effectiveState.expansionDefaults, effectiveState.collapsedGroups),
    });
    projection.assignExpandedDetail(effectiveState.expandedDetail);
    query.clearInitialWarnings();
    const stateChangesViewQuery = commit.prevKey !== commit.nextKey;
    if (stateChangesViewQuery) {
      ctx.diagnostics.bumpEpoch();
      deps.fetch.noteReason({ kind: "query-changed", facets: commit.facets });
      deps.resetData("query", { fromApplyState: true });
    }
    const restoredSelection = deserializeSelection(effectiveState.selection);
    // A restore that fails the all-matching ingress invariant auto-clears (tagged
    // 'view-change' rather than 'state').
    const resolvedSelection = selection.resolveRestored(
      restoredSelection,
      query.committed().filter,
    );
    const selectionAutoCleared = resolvedSelection !== restoredSelection;
    store.update((s) => {
      const next: GridSnapshot<TRow> = {
        ...s,
        columnLayout: columns.layout(),
        selection: resolvedSelection,
      };
      if (nextColumnFilters !== undefined) next.columnFilters = nextColumnFilters;
      else delete (next as { columnFilters?: ColumnFiltersState }).columnFilters;
      if (stateChangesViewQuery) {
        next.queryState = startQueryState(s, query.rowKey());
        next.pinnedTop = projection.pinnedTop();
        next.pinnedBottom = projection.pinnedBottom();
      }
      return next;
    });
    query.emitColumnFilterWarnings(processed.value.warnings);
    if (stateChangesViewQuery) deps.fetch.demand();
    columns.emitChange(previousColumns, "api");
    if (!sortClausesEqual(previousSort, query.committed().sort)) {
      events.sortChange.emit({ sort: query.committed().sort, previousSort, source: "state" });
    }
    if (!groupClausesEqual(previousGroupBy, query.committed().groupBy)) {
      events.groupByChange.emit({
        groupBy: query.committed().groupBy,
        previousGroupBy,
        source: "state",
      });
    }
    if (!aggregationClausesEqual(previousAggregations, query.committed().aggregations)) {
      events.aggregationsChange.emit({
        aggregations: query.committed().aggregations,
        previousAggregations,
        source: "state",
      });
    }
    if (groupTree.emitIfChanged(previousExpansion, "state") && !stateChangesViewQuery) {
      groupTree.changed();
    }
    if (!stringArraysEqual(previousExpandedDetail, projection.expandedDetail())) {
      projection.refresh();
      projection.republish();
      events.detailExpansionChange.emit({
        expandedDetail: projection.expandedDetail(),
        previousExpandedDetail,
        source: "state",
      });
    }
    if (!selectionsEqual(previousSelection, resolvedSelection)) {
      events.selectionChange.emit({
        selection: resolvedSelection,
        previousSelection,
        source: selectionAutoCleared ? "view-change" : "state",
      });
    }
    return ok(undefined);
  };

  return {
    api: {
      applyState,
      getState,
      getDefaultState: () => buildDefaultState(columns.columns()),
    },
  };
};
