/**
 * `applyState`, `getState` and `getDefaultState` (phase v2-01 §1 `query/apply-state.ts`, b2).
 *
 * `applyState` is an immediate change: it replaces the whole query state at once (a pending
 * debounced facet is committed with it, since `getState` reads the desired state) and produces at
 * most one `query-changed` plan.
 */
import { definedProps } from "../grid/internal/defined-props";
import { viewFacets } from "./view-facets";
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
import type { GridQueryController } from "./query-controller";
import { extractStateRefs, programmaticFilterFieldIds } from "./state-refs";

export interface ApplyStateDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly columns: ColumnValuesModule<TRow>;
  readonly query: GridQueryController<TRow>;
  readonly groupTree: Pick<GroupTree<TRow>, "expansion" | "assign" | "changed" | "emitIfChanged">;
  readonly projection: Pick<
    LegacyProjection<TRow>,
    "expandedDetail" | "assignExpandedDetail" | "republish" | "pinnedTop" | "pinnedBottom"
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
): Omit<GroupExpansion, "expandedGroups"> => definedProps({ expansionDefaults, collapsedGroups });

export type ApplyStateKeys = "applyState" | "getState" | "getDefaultState";

export const createApplyState = <TRow>(
  deps: ApplyStateDeps<TRow>,
): { readonly api: Pick<GridApi<TRow>, ApplyStateKeys> } => {
  const { ctx, columns, query, groupTree, projection, selection, store } = deps;
  const events = ctx.events;

  const validateApplyState = (state: GridState<TRow>): AdapterResult<void> => {
    const groupValidation = validateGroupBy(
      state.groupBy,
      ctx.schema(),
      ctx.capabilities().grouping,
    );
    if (!groupValidation.ok) return groupValidation;
    const aggregationValidation = validateAggregations(
      state.aggregations,
      ctx.schema(),
      ctx.capabilities().aggregations,
    );
    if (!aggregationValidation.ok) return aggregationValidation;
    // An all-matching restore with a missing capability (or a mismatched filter) is NOT rejected
    // here: per design §5 Phase 12 edge c a state/URL restore must be resilient and auto-clears
    // the selection instead (`resolveRestored` below). `setSelection` remains a hard validation
    // reject because it is programmatic misuse.
    const refs = extractStateRefs(state);
    const verify = columns.normalizeFor(ctx.schema(), refs);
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

  const mergePatch = (
    patch: ClearableGridStatePatch<TRow>,
    currentState: GridState<TRow>,
  ): GridState<TRow> => {
    // A key that is present replaces the current value; present with undefined clears it to
    // `cleared` (design §3 T0.1: groupBy, aggregations and sort clear to [], not to undefined).
    const pick = <T extends object, K extends keyof T, V>(
      from: T,
      key: K,
      current: V,
      cleared: V,
    ): V =>
      Object.prototype.hasOwnProperty.call(from, key)
        ? ((from[key] as V | undefined) ?? cleared)
        : current;

    // columns: top-level present clears all sub-keys; otherwise per-sub-key presence.
    const defaults = columns.defaultState();
    const currentColumns = currentState.columns;
    const columnsPatch = pick(patch, "columns", currentColumns, defaults);
    return {
      version: 3,
      columns:
        columnsPatch === currentColumns
          ? currentColumns
          : {
              order: pick(columnsPatch, "order", currentColumns.order, defaults.order),
              widths: pick(columnsPatch, "widths", currentColumns.widths, {}),
              hidden: pick(columnsPatch, "hidden", currentColumns.hidden, []),
              pinned: pick(columnsPatch, "pinned", currentColumns.pinned, {}),
            },
      sort: pick(patch, "sort", currentState.sort, []),
      expandedGroups: pick(patch, "expandedGroups", currentState.expandedGroups, []),
      expandedDetail: pick(patch, "expandedDetail", currentState.expandedDetail, []),
      selection: pick(patch, "selection", currentState.selection, { kind: "explicit", rowIds: [] }),
      ...definedProps({
        expansionDefaults: pick(
          patch,
          "expansionDefaults",
          currentState.expansionDefaults,
          undefined,
        ),
        collapsedGroups: pick(patch, "collapsedGroups", currentState.collapsedGroups, undefined),
        filter: pick(patch, "filter", currentState.filter, undefined),
        columnFilters: pick(patch, "columnFilters", currentState.columnFilters, {}),
        groupBy: pick(patch, "groupBy", currentState.groupBy, []),
        aggregations: pick(patch, "aggregations", currentState.aggregations, []),
      }),
    };
  };

  const getState = (): GridState<TRow> => {
    const desired = query.desired();
    return {
      version: 3,
      columns: columns.columnsState(),
      sort: desired.sort,
      ...groupTree.expansion(),
      expandedDetail: projection.expandedDetail(),
      selection: serializeSelection(store.getSnapshot().selection),
      ...definedProps({
        filter: query.programmaticFilter(),
        columnFilters: query.columnFilters(),
        groupBy: desired.groupBy,
        aggregations: desired.aggregations,
      }),
    };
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
    // The slots, search and params are not part of a state: they stay as they are.
    const resolved = query.resolve(
      viewFacets({ ...effectiveState, filter: processed.value.filter }),
      { hidden: effectiveState.columns.hidden },
    );
    if (!resolved.ok) return resolved;
    const previousSort = query.desired().sort;
    const previousGroupBy = query.desired().groupBy;
    const previousAggregations = query.desired().aggregations;
    const previousExpandedDetail = projection.expandedDetail();
    const previousSelection = selection.get();
    const previousColumns = columns.columnsState();
    columns.setColumnsState(effectiveState.columns);
    const commit = query.assign({
      programmaticFilter: effectiveState.filter,
      columnFilters: processed.value.columnFilters,
      ...resolved.value,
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
