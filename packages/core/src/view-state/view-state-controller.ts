/**
 * The view-state api fragment (ADR-0023; phase v2-01 §1 `view-state/view-state-controller.ts`).
 *
 * Reads the same fields `getState` reads (the desired query state), caches the projection so it
 * is referentially stable between view changes, and derives change notifications from store
 * publications. Applying a view is one step: everything is checked first, then one `applyState`
 * inside one store batch writes it.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import { isFieldBackedColumn, type Field } from "../columns/column-def";
import {
  getColumnFilterOperators,
  normalizeColumnFilterModel,
  type ColumnFilterModel,
} from "../filtering/column-filter-model";
import { createChannel } from "../grid/events";
import type { ApplyStateOptions, GridApi } from "../grid/grid-api";
import type { ClearableGridStatePatch } from "../grid/grid-state";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { GridContext, GridStore } from "../grid/internal/seams";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import type { GridQueryController } from "../query/query-controller";
import type { QuerySurface } from "../query/query-surface-model";
import type { ColumnValuesModule } from "../values/column-values";
import { defaultHeaderHeight, densityOf, type DensityValue } from "../view/density";
import { createAutoWidths, type AutoWidthOptions } from "./auto-width";
import {
  completeOrder,
  decodeViewState,
  diffViewState,
  pick,
  resolveViewStateRefs,
  shortestDefaults,
  viewStateToPatch,
  type AppliedView,
  type DroppedRef,
  type ViewDensity,
  type ViewFacet,
  type ViewState,
  type ViewStateChange,
  type ViewStateListener,
} from "./view-state";
import type { ViewStateApi, ViewStateModel } from "./view-state-model";

export interface ViewStateControllerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly columns: ColumnValuesModule<TRow>;
  readonly query: Pick<
    GridQueryController<TRow>,
    "desired" | "columnFilters" | "flush" | "state" | "hasPending"
  >;
  readonly store: Pick<GridStore<TRow>, "batch" | "getSnapshot" | "subscribe" | "update">;
  readonly surface: QuerySurface<TRow> | undefined;
  readonly groupTree: Pick<GroupTreeController<TRow>, "expansion">;
  loadedRows(): readonly TRow[];
  /** Read when it is used: the grid is made after this. */
  api(): GridApi<TRow>;
  applyState(
    patch: ClearableGridStatePatch<TRow>,
    o: ApplyStateOptions & { partial: true },
  ): AdapterResult<void>;
  isDestroyed(): boolean;
}

const COLUMN_FACETS: readonly ViewFacet[] = ["order", "widths", "hidden", "pinned"];

/** Selection, actions and markers: the same rule as `linkColumns`. */
const isSystemColumn = <TRow>(column: NormalizedColumn<TRow>): boolean =>
  column.kind === "schema" ? column.column.system === true : column.overlay.type === "actions";

const fieldOf = <TRow>(column: NormalizedColumn<TRow> | undefined): string | undefined =>
  column?.kind === "schema" && isFieldBackedColumn(column.column) ? column.column.field : undefined;

/** Text of a saved view as the type of its column, where nothing is lost by that. */
const typedValue = (type: string, value: unknown): unknown => {
  if (typeof value !== "string") return value;
  if (type === "number" && String(Number(value)) === value) return Number(value);
  return type === "boolean" && /^(true|false)$/.test(value) ? value === "true" : value;
};

const isEmpty = (value: object): boolean => Object.keys(value).length === 0;

const createViewStateController = <TRow>(
  deps: ViewStateControllerDeps<TRow>,
  options: AutoWidthOptions | undefined,
): ViewStateApi<TRow> => {
  const { columns, ctx, groupTree, query, store, surface } = deps;
  const viewApplied = createChannel<AppliedView>();
  ctx.events.viewApplied = viewApplied;

  // ─── Columns ──────────────────────────────────────────────────────────────────
  ctx.autoWidth = createAutoWidths<TRow>(
    {
      source: ctx.adapter,
      rows: deps.loadedRows,
      header(id) {
        const column = columns.byId(id);
        const own = column?.kind === "schema" ? column.column.header : undefined;
        return column?.overlay?.header ?? own ?? id;
      },
      format: columns.format,
      onPublished: (listener) => store.subscribe(listener),
      relayout: () => store.update((s) => ({ ...s, columnLayout: columns.layout() })),
    },
    options,
  );
  // Restored widths may be "auto": they start to wait for rows.
  columns.layout();

  const userIds = (): readonly string[] =>
    columns
      .columns()
      .filter((column) => !isSystemColumn(column))
      .map(({ id }) => id);
  /** The column that a query clause names, by id or by field. */
  const idOf = (name: string): string =>
    columns.byId(name)?.id ?? columns.columns().find((c) => fieldOf(c) === name)?.id ?? name;

  // ─── Reading ──────────────────────────────────────────────────────────────────
  const slotsNow = (): NonNullable<ViewState["filterSlots"]> =>
    (surface?.view.slots(query.state().surface!) ?? {}) as never;
  // What the grid was created with. A view leaves a facet out that is still so.
  const { rowHeight } = store.getSnapshot().viewport;
  const firstDensity: ViewDensity = { rowHeight };
  const firstSlots = slotsNow();
  const firstComputed = surface?.view.computed();

  const densityNow = (): ViewDensity | undefined => {
    const host = densityOf(deps.api());
    const { explicit, rowHeight, headerHeight, groupRowHeight } = host.getDensity();
    if (!explicit || host.isControlled("density")) return undefined;
    const density: DensityValue = {
      rowHeight,
      ...(headerHeight !== defaultHeaderHeight(rowHeight) && { headerHeight }),
      ...(groupRowHeight !== rowHeight && { groupRowHeight }),
    };
    return Object.keys(density).length === 1 && rowHeight === firstDensity.rowHeight
      ? undefined
      : density;
  };

  /** A view with its optional facets only where they are not empty, now or at the start. */
  const viewOf = (
    base: Omit<ViewState, "version">,
    { computedColumns, expansionDefaults, filterSlots = {}, density }: Partial<ViewState>,
  ): ViewState => ({
    version: 1,
    ...base,
    ...((computedColumns?.length || firstComputed?.length) && {
      computedColumns: computedColumns ?? [],
    }),
    ...(expansionDefaults?.length && { expansionDefaults }),
    ...(!(isEmpty(filterSlots) && isEmpty(firstSlots)) && { filterSlots }),
    ...(density && { density }),
  });

  /** What a view is made of: it is made again when one of these is another object. */
  const sources = (): readonly unknown[] => [
    columns.columnsState(),
    columns.columns(),
    query.desired().sort,
    query.desired().groupBy,
    query.columnFilters(),
    groupTree.expansion(),
    query.state().surface,
    surface?.view.computed(),
    densityOf(deps.api()).getDensity(),
    densityOf(deps.api()).isControlled("density"),
  ];
  let cache: { readonly of: readonly unknown[]; readonly value: ViewState } | undefined;

  const getViewState = (): ViewState => {
    const of = sources();
    if (cache && of.every((source, i) => source === cache?.of[i])) return cache.value;
    const { order, widths, hidden, pinned } = columns.columnsState();
    const ids = userIds();
    const known = new Set(ids);
    const isKnown = (id: string): boolean => known.has(id);
    const { sort = [], groupBy = [] } = query.desired();
    const fresh = viewOf(
      {
        columns: {
          order: completeOrder(order, ids),
          widths: pick(widths, isKnown),
          hidden: hidden.filter(isKnown),
          pinned: pick(pinned, isKnown),
        },
        sort: sort.map(({ field, direction }) => ({ columnId: idOf(field), direction })),
        groupBy: groupBy.map(({ field, ...direction }) => ({
          columnId: idOf(field),
          ...direction,
        })),
        filters: { ...query.columnFilters() },
      },
      {
        computedColumns: surface?.view.computed(),
        expansionDefaults: shortestDefaults(groupTree.expansion().expansionDefaults),
        filterSlots: slotsNow(),
        density: densityNow(),
      } as Partial<ViewState>,
    );
    const value = cache && diffViewState(cache.value, fresh).length === 0 ? cache.value : fresh;
    cache = { of, value };
    return value;
  };

  let defaults: { readonly of: unknown; readonly value: ViewState } | undefined;
  const getDefaultViewState = (): ViewState => {
    const of = columns.columns();
    if (defaults?.of !== of) {
      const computed = new Set(surface?.view.computed()?.map(({ id }) => id));
      const first = new Set(firstComputed?.map(({ id }) => id));
      const value = viewOf(
        {
          columns: {
            // Computed columns that were added since are no part of it.
            order: userIds().filter((id) => !computed.has(id) || first.has(id)),
            widths: {},
            hidden: [],
            pinned: {},
          },
          sort: [],
          groupBy: [],
          filters: {},
        },
        { ...(firstComputed && { computedColumns: firstComputed }), filterSlots: firstSlots },
      );
      defaults = { of, value };
    }
    return defaults.value;
  };

  // ─── Changes ──────────────────────────────────────────────────────────────────
  const listeners = new Set<ViewStateListener>();
  let stopListening: (() => void) | undefined;
  let lastNotified: ViewState | undefined;
  let lastColumns: unknown;
  let applying = false;

  const notify = (origin: ViewStateChange["origin"], published = false): void => {
    if (!lastNotified || applying) return;
    const next = getViewState();
    if (next === lastNotified) return;
    const facets = diffViewState(lastNotified, next);
    // Column changes are published first; the `columnsChange` that follows says whose they are.
    const columnsNow = columns.columnsState();
    if (published && columnsNow !== lastColumns && facets.some((f) => COLUMN_FACETS.includes(f))) {
      return;
    }
    lastNotified = next;
    lastColumns = columnsNow;
    if (facets.length === 0) return;
    for (const listener of Array.from(listeners)) listener(next, { facets, origin });
  };

  const listen = (): void => {
    lastNotified = getViewState();
    lastColumns = columns.columnsState();
    const stops = [
      store.subscribe(() => notify("user", true)),
      ctx.events.columnsChange.observable.subscribe(({ origin }) =>
        notify(origin === "link" ? "link" : "user"),
      ),
      densityOf(deps.api()).subscribeDensity(() => notify("user")),
    ];
    stopListening = () => {
      for (const stop of stops) stop();
      stopListening = undefined;
      lastNotified = undefined;
    };
  };

  // ─── Applying ─────────────────────────────────────────────────────────────────
  /** The filter with its values typed as the column has them; undefined when it cannot filter so. */
  const filterFor = (id: string, model: ColumnFilterModel): ColumnFilterModel | undefined => {
    const column = columns.byId(id);
    if (!column || fieldOf(column) === undefined || column.kind !== "schema") return undefined;
    const { type } = column.column;
    const typed = Object.fromEntries(
      Object.entries(model).map(([key, value]) => [
        key,
        key === "op"
          ? value
          : Array.isArray(value)
            ? value.map((v) => typedValue(type, v))
            : typedValue(type, value),
      ]),
    ) as ColumnFilterModel;
    const operators = getColumnFilterOperators({ column, capabilities: ctx.capabilities() });
    return operators.includes(typed.op) ? typed : undefined;
  };

  /** The slots of a view that this grid can filter by. */
  const fitSlots = (
    slots: NonNullable<ViewState["filterSlots"]>,
    dropped: DroppedRef[],
  ): NonNullable<ViewState["filterSlots"]> =>
    pick(slots, (ref) => {
      const inViews = ref === "user" || ref.startsWith("quick:");
      if (inViews && surface?.api.validateFilter(slots[ref] as never).ok) return true;
      dropped.push({ facet: "filterSlots", ref, widensResult: true });
      return false;
    });

  const applyViewState: GridApi<TRow>["applyViewState"] = (state, options) => {
    if (deps.isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
    const decoded = decodeViewState(state);
    if (!decoded.ok) return decoded;
    const wanted = { ...getDefaultViewState(), ...decoded.value.state };
    const before = getViewState();
    const host = densityOf(deps.api());
    const controlled = host.isControlled("density");
    const ignored: ViewFacet[] = [];
    if (!isEmpty(wanted.columns.labels ?? {})) ignored.push("labels");
    if (controlled && wanted.density) ignored.push("density");

    // The columns and filters of the view may be about its computed columns: those come first.
    const staged = surface?.view.stage(decoded.value.state.computedColumns ?? firstComputed);
    const fail = (error: AdapterResult<never>): AdapterResult<never> => {
      staged?.undo();
      return error;
    };
    const noComputed = surface ? staged!.dropped : (wanted.computedColumns ?? []).map((c) => c.id);
    const { grouping } = ctx.capabilities();
    const resolved = resolveViewStateRefs(wanted, userIds(), {
      isSystem(id) {
        const column = columns.byId(id);
        return column !== undefined && isSystemColumn(column);
      },
      isLocked(id) {
        const column = columns.byId(id);
        return column?.kind === "schema" && column.column.lockVisible === true;
      },
      canSort: (id) => columns.byId(id)?.kind === "schema",
      canGroup: (id, level) =>
        grouping.enabled &&
        level < (grouping.maxDepth ?? Infinity) &&
        fieldOf(columns.byId(id)) !== undefined,
      filter: filterFor,
    });
    const dropped: DroppedRef[] = [
      ...noComputed.map((ref) => ({ facet: "computedColumns", ref, widensResult: false }) as const),
      ...resolved.dropped,
    ];
    const filterSlots = fitSlots(wanted.filterSlots ?? {}, dropped);
    if (dropped.length > 0 && options?.onUnknownRef === "error") {
      const refs = dropped.map((d) => `${d.facet}:${d.ref}`).join(", ");
      return fail(err(gridError("validation", `This grid cannot have all of the view (${refs}).`)));
    }

    const { columns: layout, sort, groupBy, filters } = resolved.state;
    const next = viewOf(
      {
        columns: layout,
        sort,
        groupBy,
        // An empty value filters nothing, and the grid does not keep it.
        filters: pick(filters, (id) => Boolean(normalizeColumnFilterModel(filters[id]))),
      },
      {
        ...(surface && { computedColumns: surface.view.computed() ?? [] }),
        expansionDefaults: shortestDefaults(wanted.expansionDefaults),
        filterSlots,
        ...(!controlled && wanted.density && { density: wanted.density }),
      },
    );
    const facets = diffViewState(before, next);
    const inState = facets.filter((facet) => facet !== "density");
    const write = (): AdapterResult<void> => {
      if (inState.length === 0) {
        query.flush(); // like any other call of the api: what waits for a debounce goes now
      } else {
        const allIds = columns.columns().map(({ id }) => id);
        const applied = deps.applyState(
          viewStateToPatch<TRow>(
            next,
            inState,
            columns.columnsState(),
            allIds,
            (id) => (fieldOf(columns.byId(id)) ?? id) as Field<TRow>,
          ),
          {
            partial: true,
            surface: surface?.view.withSlots(
              query.state().surface!,
              filterSlots as never,
            ) as ApplyStateOptions["surface"],
          },
        );
        if (!applied.ok) return applied;
      }
      return facets.includes("density")
        ? host.setDensity(next.density ?? firstDensity)
        : ok(undefined);
    };
    applying = true;
    try {
      const written = store.batch(write);
      if (!written.ok) return fail(written);
    } finally {
      applying = false;
    }
    notify("api");
    const result: AppliedView = { applied: getViewState(), dropped, ignored };
    viewApplied.emit(result);
    return ok(result);
  };

  return {
    getViewState,
    getDefaultViewState,
    applyViewState,
    resetViewState: () => applyViewState(getDefaultViewState()),
    subscribeViewState(listener) {
      if (deps.isDestroyed()) return () => {};
      listeners.add(listener);
      if (!stopListening) listen();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stopListening?.();
      };
    },
  };
};

export interface ViewStateOptions {
  /**
   * The view to open with, as saved: a `ViewState`, what `encodeViewState` wrote, or a function that
   * reads it (`storage.load`), called once for each grid. `null` and `undefined`: there is none. A view
   * that arrives later goes through `applyViewState`.
   */
  readonly initial?: unknown;
  /** How `"auto"` column widths are measured. */
  readonly autoWidth?: AutoWidthOptions;
}

/**
 * Views of a grid: `createGrid({ viewState: viewState({ initial }) })`, and the same option of
 * `useGridApi`. A grid without it cannot read or apply views, and does not bundle them.
 */
export const viewState = ({ initial, autoWidth }: ViewStateOptions = {}): ViewStateModel => ({
  initial,
  create: (deps) => createViewStateController(deps, autoWidth),
  open(api) {
    const saved: unknown = typeof initial === "function" ? initial() : initial;
    if (saved === undefined || saved === null) return;
    // Nobody can listen to the grid yet, and a view that is left out shows other rows than the user
    // saved: said on the console, in production too.
    const applied = api.applyViewState(saved);
    const lost = applied.ok ? applied.value.dropped.map((d) => `${d.facet}:${d.ref}`) : [];
    if (!applied.ok) {
      console.error(`[bmesh] viewState.initial was rejected: ${applied.error.message}`);
    } else if (lost.length > 0) {
      console.error(
        `[bmesh] viewState.initial has parts that this grid cannot have: ${lost.join(", ")}`,
      );
    }
  },
});
