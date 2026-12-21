/**
 * The view-state api fragment (ADR-0023; phase v2-01 §1 `view-state/view-state-controller.ts`).
 *
 * Reads the same fields `getState` reads (the desired query state), caches the projection so it
 * is referentially stable between view changes, and derives change notifications from store
 * publications (no extra publish points).
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";
import type { ClearableGridStatePatch, GridState } from "../grid/grid-state";
import { getDefaultState as buildDefaultState } from "../grid/state-codec";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { GridQueryController } from "../query/query-controller";
import type { ColumnValuesModule } from "../values/column-values";
import {
  decodeViewState,
  diffViewState,
  resolveViewStateRefs,
  viewStateFromGridState,
  viewStateToPatch,
  type ViewState,
  type ViewStateListener,
} from "./view-state";

export type ViewStateApiKeys =
  | "getViewState"
  | "getDefaultViewState"
  | "applyViewState"
  | "resetViewState"
  | "subscribeViewState";

export interface ViewStateControllerDeps<TRow> {
  readonly columns: Pick<ColumnValuesModule<TRow>, "columns" | "columnsState">;
  readonly query: Pick<GridQueryController<TRow>, "desired" | "columnFilters">;
  readonly store: { subscribe(listener: () => void): () => void };
  applyState(patch: ClearableGridStatePatch<TRow>, o: { partial: true }): AdapterResult<void>;
  isDestroyed(): boolean;
}

export const createViewStateController = <TRow>(
  deps: ViewStateControllerDeps<TRow>,
): { readonly api: Pick<GridApi<TRow>, ViewStateApiKeys> } => {
  const { columns, query } = deps;
  let viewStateCache:
    | {
        columns: GridState<TRow>["columns"];
        sort: unknown;
        groupBy: unknown;
        columnFilters: unknown;
        normalized: readonly NormalizedColumn<TRow>[];
        value: ViewState;
      }
    | undefined;
  let defaultViewStateCache:
    | { normalized: readonly NormalizedColumn<TRow>[]; value: ViewState }
    | undefined;
  const listeners = new Set<ViewStateListener>();
  let storeUnsubscribe: (() => void) | undefined;
  let lastNotified: ViewState | undefined;
  let origin: "user" | "api" = "user";
  const columnIdsForView = (): readonly string[] => columns.columns().map((c) => c.id);

  const getViewState = (): ViewState => {
    const c = viewStateCache;
    const desired = query.desired();
    const columnFilters = query.columnFilters();
    if (
      c &&
      c.columns === columns.columnsState() &&
      c.sort === desired.sort &&
      c.groupBy === desired.groupBy &&
      c.columnFilters === columnFilters &&
      c.normalized === columns.columns()
    ) {
      return c.value;
    }
    const fresh = viewStateFromGridState<TRow>(
      {
        columns: columns.columnsState(),
        sort: desired.sort,
        ...(desired.groupBy !== undefined ? { groupBy: desired.groupBy } : {}),
        ...(columnFilters !== undefined ? { columnFilters } : {}),
      },
      columnIdsForView(),
    );
    const value = c && diffViewState(c.value, fresh).length === 0 ? c.value : fresh;
    viewStateCache = {
      columns: columns.columnsState(),
      sort: desired.sort,
      groupBy: desired.groupBy,
      columnFilters,
      normalized: columns.columns(),
      value,
    };
    return value;
  };

  const notifyIfChanged = (): void => {
    if (!lastNotified) return;
    const next = getViewState();
    if (next === lastNotified) return;
    const facets = diffViewState(lastNotified, next);
    lastNotified = next;
    if (facets.length === 0) return;
    const change = { facets, origin };
    for (const listener of Array.from(listeners)) listener(next, change);
  };

  const getDefaultViewState = (): ViewState => {
    if (defaultViewStateCache?.normalized !== columns.columns()) {
      defaultViewStateCache = {
        normalized: columns.columns(),
        value: viewStateFromGridState<TRow>(
          buildDefaultState(columns.columns()),
          columnIdsForView(),
        ),
      };
    }
    return defaultViewStateCache.value;
  };

  const applyViewState: GridApi<TRow>["applyViewState"] = (state, options) => {
    if (deps.isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
    const decoded = decodeViewState(state);
    if (!decoded.ok) return decoded;
    const { state: next, dropped } = resolveViewStateRefs(decoded.value.state, columnIdsForView());
    if (dropped.length > 0 && options?.onUnknownRef === "error") {
      const refs = dropped.map((d) => `${d.facet}:${d.ref}`).join(", ");
      return err(gridError("validation", `View state references unknown columns (${refs}).`));
    }
    const facets = diffViewState(getViewState(), next);
    if (facets.length === 0) return ok({ dropped });
    origin = "api";
    try {
      const applied = deps.applyState(viewStateToPatch<TRow>(next, facets), { partial: true });
      if (!applied.ok) return applied;
      notifyIfChanged();
    } finally {
      origin = "user";
    }
    return ok({ dropped });
  };

  return {
    api: {
      getViewState,
      getDefaultViewState,
      applyViewState,
      resetViewState: () => applyViewState(getDefaultViewState()),
      subscribeViewState(listener) {
        if (deps.isDestroyed()) return () => {};
        listeners.add(listener);
        if (!storeUnsubscribe) {
          lastNotified = getViewState();
          storeUnsubscribe = deps.store.subscribe(notifyIfChanged);
        }
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0 && storeUnsubscribe) {
            storeUnsubscribe();
            storeUnsubscribe = undefined;
            lastNotified = undefined;
          }
        };
      },
    },
  };
};
