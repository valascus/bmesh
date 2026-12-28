/**
 * Search, filter slots, params and computed columns (master plan §7.11, §8.2, §8.3, D-16, D-17).
 *
 * The query controller owns the state (`SurfaceState`) with the other facets, so one debounce, one
 * flush and one commit serve them all. This module turns that state into the query: it ANDs the
 * slots, resolves the searched fields, lowers a search the adapter does not have, and picks the
 * computed columns to request.
 */
import type { Adapter } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, invalid, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, SearchSpec } from "../adapter/query";
import { isFieldBackedColumn, type ColumnDef, type Field } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { getColumnFilterOperators } from "../filtering/column-filter-model";
import { Operator, validOperatorsByColumnType } from "../filtering/operators";
import { isFilterExpr } from "../filtering/is-filter-expr";
import { MAX_FILTER_VALUES, typedOperand } from "../filtering/typed-operand";
import { valueOrThrow } from "../grid/grid-config-error";
import { filtersCanonicallyEqual } from "../grid/internal/equality";
import type { ViewQuery } from "../grid/internal/seams";
import { canonicalRepr, validateSerializableValue } from "../grid/query-key";
import { resolveColumnValues } from "../values/column-values-model";
import { canonicalFilterKey, rowBlockKey } from "./canonical-key";
import { filterMisfit, undeclared } from "./check-query";
import { computedColumnDef, zoneOf } from "./computed-column-def";
import { DEFAULT_FILTER_DEBOUNCE_MS } from "./query-controller";
import type {
  ComputedColumnDef,
  FilterSlots,
  QueryParams,
  QuerySurface,
  QuerySurfaceHost,
  QuerySurfaceModel,
  ResolvedQuery,
  SurfaceState,
} from "./query-surface-model";
import { extractStateRefs, programmaticFilterFieldIds } from "./state-refs";
import { viewFacets } from "./view-facets";

export interface QuerySurfaceOptions<TRow> {
  /**
   * How long a search waits for the next key, in ms. Default 250, and 0 for an adapter that answers
   * from memory (`Adapter.local`). Use 0 when the app debounces the input itself.
   */
  readonly searchDebounceMs?: number;
  /** What the first request has, before any setter is called. */
  readonly filterSlots?: FilterSlots<TRow>;
  readonly params?: QueryParams;
  readonly computedColumns?: readonly ComputedColumnDef[];
}

const REMOTE_SEARCH_DEBOUNCE_MS = 250;

/** The slots that a user fills. The others belong to the app, such as `scope`. */
const isOfUser = (name: string): boolean => /^(user$|quick:)/.test(name);

const isComputed = <TRow>(column: ColumnDef<TRow>): boolean => column.source?.kind === "computed";

const and = <TRow>(
  parts: readonly (FilterExpr<TRow> | undefined)[],
): FilterExpr<TRow> | undefined => {
  const children = parts.filter((part) => part !== undefined);
  return children.length > 1 ? { kind: "and", children } : children[0];
};

/** What a query can call a column: its id, its field and the key the server knows. */
const namesOf = <TRow>(column: ColumnDef<TRow>): readonly string[] => [
  column.id,
  ...(isFieldBackedColumn(column) ? [column.field] : []),
  ...(column.serverKey === undefined ? [] : [column.serverKey]),
];

/** Checks a filter as a slot is checked: against the columns and the adapter, and that it has a key. */
const checkFilter = <TRow>(
  filter: FilterExpr<TRow>,
  columns: readonly ColumnDef<TRow>[],
  { capabilities, local = false }: Adapter<TRow>,
): AdapterResult<void> => {
  const misfit = filterMisfit(filter, { columns, capabilities, local }, true);
  return misfit ? invalid(misfit.message) : ok(undefined);
};

/** The filter with typed values; undefined when one does not fit its column. */
const typedFilter = <TRow>(
  filter: FilterExpr<TRow>,
  columns: readonly ColumnDef<TRow>[],
): FilterExpr<TRow> | undefined => {
  switch (filter.kind) {
    case "not": {
      const child = typedFilter(filter.child, columns);
      return child && { ...filter, child };
    }
    case "and":
    case "or": {
      const children = filter.children.flatMap((child) => typedFilter(child, columns) ?? []);
      return children.length < filter.children.length ? undefined : { ...filter, children };
    }
    case "id-in":
      return filter.ids.length > MAX_FILTER_VALUES ? undefined : filter;
    case "false":
      return filter;
    case "predicate": {
      const { field, value } = filter.predicate;
      const column =
        columns.find((c) => isFieldBackedColumn(c) && c.field === field) ??
        columns.find((c) => namesOf(c).includes(field));
      if (!column || value === undefined) return filter;
      const typed = typedOperand(column, value);
      return typed === undefined
        ? undefined
        : { ...filter, predicate: { ...filter.predicate, value: typed } };
    }
  }
};

const definitionOf = <TRow>(column: ColumnDef<TRow>): readonly unknown[] => {
  const { id, type, header, source, groupable } = column;
  return [
    id,
    type,
    zoneOf(column).timeZone ?? null,
    header ?? null,
    source?.expression ?? null,
    groupable ?? null,
  ];
};

const partsOf = ({
  id,
  expression,
  dataType,
  header,
  timeZone,
  groupable,
}: ComputedColumnDef): readonly unknown[] => [
  id,
  expression,
  dataType,
  timeZone ?? null,
  header ?? null,
  groupable ?? null,
];

const equal = (a: unknown, b: unknown): boolean =>
  a === b || canonicalRepr(a ?? null) === canonicalRepr(b ?? null);

const copyParams = (params: QueryParams | undefined): QueryParams | undefined =>
  params && Object.keys(params).length > 0 ? structuredClone(params) : undefined;

const createQuerySurface = <TRow>(
  ctx: Parameters<QuerySurfaceModel<TRow>["create"]>[0],
  host: () => QuerySurfaceHost<TRow>,
  options: QuerySurfaceOptions<TRow>,
): QuerySurface<TRow> => {
  const capabilitiesNow = (): AdapterCapabilities => ctx.adapter().capabilities;
  /** `undefined`: the computed columns of the adapter's own schema. */
  let catalogue = options.computedColumns?.map((def) => ({ ...def }));
  let merged:
    | {
        from: readonly ColumnDef<TRow>[];
        defs: typeof catalogue;
        schema: readonly ColumnDef<TRow>[];
      }
    | undefined;
  /** `quick:*` slots that no view keeps. */
  const passing = new Set<string>();
  const inViews = (name: string): boolean => isOfUser(name) && !passing.has(name);
  /** The last search made: an equal one is the same object. */
  let spec: SearchSpec | undefined;

  // ─── Computed columns ─────────────────────────────────────────────────────────
  const merge = (
    { columns, capabilities }: Adapter<TRow>,
    wanted = catalogue,
  ): AdapterResult<readonly ColumnDef<TRow>[]> => {
    if (wanted === undefined) return ok(columns);
    if (wanted.length > 0 && capabilities.computedColumns !== true) {
      return invalid("This adapter does not support computed columns.");
    }
    const defs = new Map(wanted.map((def) => [def.id, def]));
    if (defs.size < wanted.length) return invalid("Two computed columns have the same id.");
    const schema: ColumnDef<TRow>[] = [];
    for (const column of columns) {
      const def = defs.get(column.id);
      if (!isComputed(column)) {
        if (def) return invalid(`Column "${def.id}" is not a computed column.`);
        schema.push(column);
      } else if (def) schema.push(computedColumnDef(def, column));
      defs.delete(column.id);
    }
    for (const def of defs.values()) {
      if (
        def.id === "" ||
        def.dataType === "actions" ||
        !Object.hasOwn(validOperatorsByColumnType, def.dataType)
      ) {
        return invalid(`"${def.id}" cannot be a computed column.`);
      }
      schema.push(computedColumnDef(def));
    }
    return ok(schema);
  };

  const schema = (adapter = ctx.adapter()): readonly ColumnDef<TRow>[] => {
    const { columns } = adapter;
    if (merged?.from === columns && merged.defs === catalogue) return merged.schema;
    const next = merge(adapter);
    if (!next.ok) return columns;
    // An adapter that is only being checked does not take the place of the current one.
    if (adapter === ctx.adapter()) merged = { from: columns, defs: catalogue, schema: next.value };
    return next.value;
  };
  valueOrThrow(merge(ctx.adapter()));

  // ─── The query ────────────────────────────────────────────────────────────────
  /** What decides whether rows are fetched. */
  const keyOf = (query: ViewQuery<TRow>): string | undefined => {
    const key = rowBlockKey(query, !!query.groupBy?.length);
    return key.ok ? key.value : undefined;
  };

  /** The computed columns, by id or by the key that is searched, that a query asks for. */
  const askedFor = (query: ViewQuery<TRow> | undefined): ReadonlySet<string> =>
    new Set([...(query?.computedColumns ?? []).map((c) => c.id), ...(query?.search?.fields ?? [])]);

  const resolve: QuerySurface<TRow>["resolve"] = (query, asked, base, target, misfits) => {
    const { adapter = ctx.adapter(), hidden } = target;
    const { capabilities, local } = adapter;
    const next = adapter === ctx.adapter() ? ok(schema()) : merge(adapter);
    if (!next.ok) return next;
    const columns = next.value;
    // Params, and every slot but the user's, are restrictions of the app: rows without them are none that
    // it wants to show. The query is refused, not the restriction dropped.
    if (local && asked.params) {
      const names = Object.keys(asked.params).join(", ");
      return invalid(`Rows in memory cannot use params: ${names}.`);
    }
    let state = asked;
    for (const [name, slot] of Object.entries(asked.slots)) {
      const misfit = filterMisfit(slot, { columns, capabilities, local: local === true }, true);
      if (!misfit) continue;
      if (!isOfUser(name)) return invalid(`Slot "${name}": ${misfit.message}`);
      misfits.push({ ...misfit, facet: "filterSlots", columnId: name });
      const { [name]: _, ...slots } = state.slots;
      state = { ...state, slots };
    }
    const filter = and([query.filter, ...Object.values(state.slots)]);
    const values = columns.map((column) => resolveColumnValues(column));
    const { search: searching, computedColumns: computes } = capabilities;

    const used = new Set<string>([
      ...programmaticFilterFieldIds(filter),
      ...[...(query.sort ?? []), ...(query.groupBy ?? [])].map((clause) => String(clause.field)),
      ...(query.aggregations ?? []).flatMap((a) => [String(a.field ?? ""), ...[a.by ?? []].flat()]),
    ]);
    const before = askedFor(base);

    /** The query that asks for these computed columns. */
    const build = (keep: boolean): AdapterResult<ResolvedQuery<TRow>> => {
      const wanted = values.filter(
        ({ id, column }) =>
          !isComputed(column) ||
          !hidden.includes(id) ||
          namesOf(column).some((name) => used.has(name) || (keep && before.has(name))),
      );
      const computedColumns = wanted
        .flatMap(({ id, column, column: { source, type } }) =>
          computes && source
            ? [{ id, expression: source.expression, dataType: type, ...zoneOf(column) }]
            : [],
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1));

      let search: SearchSpec | undefined;
      let lowered: FilterExpr<TRow> | undefined;
      if (state.text !== "") {
        const fields = wanted.flatMap((value) => {
          const { id, column, searchableByDefault, serverKey } = value;
          const key = local ? id : serverKey;
          if (!searchableByDefault || key === undefined) return [];
          if (!local && isComputed(column) && !computes) return [];
          if (searching) {
            const listed = searching.fields;
            return listed === "any" || listed.includes(id) || listed.includes(key) ? [key] : [];
          }
          const operators = getColumnFilterOperators({
            column: { kind: "schema", id, column, copyable: false },
            capabilities,
          });
          return operators.includes(Operator.Contains) ? [serverKey ?? id] : [];
        });
        if (fields.length === 0) {
          const { enabled, operators } = capabilities.filtering;
          return invalid(
            searching || (enabled && operators.includes(Operator.Contains))
              ? "No column of this grid can be searched."
              : undeclared("search").message,
          );
        }
        search = { text: state.text, fields, mode: "contains" };
        if (equal(spec, search)) search = spec;
        else spec = search;
        if (!searching) {
          const children = fields.map((field): FilterExpr<TRow> => ({
            kind: "predicate",
            predicate: { field: field as Field<TRow>, op: Operator.Contains, value: state.text },
          }));
          lowered = children.length > 1 ? { kind: "or", children } : children[0];
        }
      }
      const all = and([filter, lowered]);
      return ok({
        surface: state,
        own: viewFacets({ filter, search }),
        viewQuery: viewFacets({
          ...query,
          filter: base?.filter && filtersCanonicallyEqual(base.filter, all) ? base.filter : all,
          search: searching ? search : undefined,
          params: state.params,
          computedColumns: computedColumns.length > 0 ? computedColumns : undefined,
        }),
      });
    };

    const choose = (): AdapterResult<ResolvedQuery<TRow>> => {
      // A computed column that was hidden stays in the query until rows are fetched for another reason:
      // hiding a column never fetches (D-17, E-175).
      if (before.size === 0 || !base) return build(false);
      const kept = build(true);
      if (kept.ok && keyOf(kept.value.viewQuery) === keyOf(base)) return kept;
      // A search whose only column was hidden goes on searching it.
      const exact = build(false);
      return exact.ok ? exact : kept;
    };
    const resolved = choose();
    // Only a search can fail here.
    if (resolved.ok) return resolved;
    const { message } = resolved.error;
    misfits.push({ facet: "search", kind: "unsupported", columnId: state.text, message });
    state = { ...state, text: "" };
    return choose();
  };

  const changed: QuerySurface<TRow>["changed"] = (prev, next) => {
    const facets: QueryFacet[] = [];
    if (!filtersCanonicallyEqual(prev.own?.filter, next.own?.filter)) facets.push("filter");
    if (!equal(prev.own?.search, next.own?.search)) facets.push("search");
    if (!equal(prev.viewQuery.params, next.viewQuery.params)) facets.push("params");
    if (!equal(prev.viewQuery.computedColumns, next.viewQuery.computedColumns)) {
      facets.push("computedColumns");
    }
    return facets;
  };

  const matchesOther: QuerySurface<TRow>["matchesOther"] = (prev, next) => {
    const facets = changed(prev, next);
    if (facets.some((facet) => facet !== "computedColumns")) return true;
    // The filter and the search read the same columns, but one may compute something else now.
    const { filter, search } = next.viewQuery;
    const read = new Set([...programmaticFilterFieldIds(filter), ...(search?.fields ?? [])]);
    const before = new Map(prev.viewQuery.computedColumns?.map((c) => [c.id, c]));
    return (next.viewQuery.computedColumns ?? []).some(
      (c) =>
        before.has(c.id) &&
        !equal(before.get(c.id), c) &&
        schema().some((column) => column.id === c.id && namesOf(column).some((n) => read.has(n))),
    );
  };

  const surfaceState = (): SurfaceState<TRow> => host().query.state().surface!;
  const isDestroyed = (): boolean => host().api.status === "destroyed";

  // Showing a computed column that the query does not ask for changes the query.
  ctx.events.columnsChange.observable.subscribe(({ kind, columnIds }) => {
    const { columns, query } = host();
    if (kind !== "hidden" || isDestroyed()) return;
    if (!capabilitiesNow().computedColumns && surfaceState().text === "") return;
    const { hidden } = columns.columnsState();
    const asked = askedFor(query.desired());
    const shown = schema().some(
      (column) =>
        isComputed(column) &&
        columnIds.includes(column.id) &&
        !hidden.includes(column.id) &&
        !asked.has(column.id),
    );
    if (shown) query.change({}, { debounceMs: 0 });
  });

  // ─── Setters ──────────────────────────────────────────────────────────────────
  const change = (patch: Partial<SurfaceState<TRow>>, debounceMs = 0): AdapterResult<void> =>
    host().query.change(
      { surface: { ...surfaceState(), ...patch } },
      // A grid that is not running has nothing to wait for: its first request has the change.
      { debounceMs: ctx.isLive() ? debounceMs : 0 },
    );

  return {
    initial: {
      slots: options.filterSlots ?? {},
      text: "",
      params: copyParams(options.params),
    },
    schemaFor(adapter, loaded) {
      const columns = schema(adapter);
      if (!loaded || !adapter.capabilities.computedColumns) return columns;
      const requested = host().query.committed().computedColumns ?? [];
      return columns.filter(
        ({ id, source, valueGetter }) =>
          !source || valueGetter || requested.some((request) => request.id === id),
      );
    },
    scopeError: ({ search, params }) =>
      search || params
        ? gridError(
            "validation",
            "During a search of the adapter, or with params, only single rows can be selected.",
          )
        : undefined,
    resolve,
    changed,
    matchesOther,
    view: {
      isFilter: (filter) => isFilterExpr(filter),
      fit(name, filter) {
        const fit = inViews(name) ? typedFilter(filter, schema()) : undefined;
        return fit && checkFilter(fit, schema(), ctx.adapter()).ok ? fit : undefined;
      },
      slots: ({ slots }) =>
        Object.fromEntries(Object.entries(slots).filter(([name]) => inViews(name))),
      withSlots: (state, slots) => ({
        ...state,
        slots: {
          ...Object.fromEntries(Object.entries(state.slots).filter(([name]) => !inViews(name))),
          ...slots,
        },
      }),
      computed: () => catalogue,
      stage(defs) {
        const { columns } = host();
        const previous = { catalogue, merged, normalized: columns.columns() };
        const undo = (): void => {
          ({ catalogue, merged } = previous);
          columns.commit(previous.normalized);
        };
        const dropped: string[] = [];
        const fit: ComputedColumnDef[] = [];
        for (const def of defs ?? []) {
          if (merge(ctx.adapter(), [...fit, def]).ok) fit.push({ ...def });
          else dropped.push(def.id);
        }
        const same = equal(catalogue?.map(partsOf), defs && fit.map(partsOf));
        if (same) return { dropped, undo() {} };
        catalogue = defs && fit;
        const normalized = columns.normalizeFor(schema());
        if (!normalized.ok) {
          undo();
          return { dropped: (defs ?? []).map(({ id }) => id), undo() {} };
        }
        columns.commit(normalized.value);
        return { dropped, undo };
      },
    },
    api: {
      setSearch(input) {
        const text = input.trim();
        const { text: before } = surfaceState();
        const same = capabilitiesNow().search?.ignoresCase
          ? text.toLowerCase() === before.toLowerCase()
          : text === before;
        if (same && !isDestroyed()) return ok(undefined);
        const wait = ctx.adapter().local === true ? 0 : REMOTE_SEARCH_DEBOUNCE_MS;
        return change({ text }, options.searchDebounceMs ?? wait);
      },
      getSearch: () => host().query.state().own?.search,
      flushQuery() {
        if (isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
        host().query.flush();
        return ok(undefined);
      },
      setFilterSlot(name, filter, o) {
        if (name === "view" || name === "search") {
          const setter = name === "view" ? "setColumnFilter" : "setSearch";
          return invalid(`Use ${setter} for the "${name}" slot.`);
        }
        const kept = inViews(name);
        const wasPassing = passing.has(name);
        const passes = (isPassing: boolean): void =>
          void (isPassing ? passing.add(name) : passing.delete(name));
        passes(o?.persist === false);
        const { [name]: previous, ...others } = surfaceState().slots;
        const [before, key] = [canonicalFilterKey(previous), canonicalFilterKey(filter)];
        if (
          key.ok &&
          before.ok &&
          before.value === key.value &&
          kept === inViews(name) &&
          !isDestroyed()
        ) {
          return ok(undefined);
        }
        const slots = filter === undefined ? others : { ...others, [name]: filter };
        const wait = host().options.filterDebounceMs ?? DEFAULT_FILTER_DEBOUNCE_MS;
        const applied = change({ slots }, o?.debounce === true ? wait : 0);
        if (!applied.ok) passes(wasPassing);
        return applied;
      },
      getFilterSlots: () => surfaceState().slots,
      validateFilter: (filter) => checkFilter(filter, schema(), ctx.adapter()),
      setParams(params) {
        const valid = validateSerializableValue(params);
        if (!valid.ok) return invalid(`params: ${valid.error.message}`);
        const next = copyParams(params);
        const same = equal(next, surfaceState().params) && !isDestroyed();
        return same ? ok(undefined) : change({ params: next });
      },
      getParams: () => surfaceState().params,
      setComputedColumns(defs) {
        const { api, columns, query, store } = host();
        if (isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
        const adapter = ctx.adapter();
        const before = schema();
        const previous = { catalogue, normalized: columns.columns() };
        catalogue = defs.map((def) => ({ ...def }));
        const apply = (): AdapterResult<boolean> => {
          const next = merge(adapter);
          if (!next.ok) return next;
          if (equal(before.map(definitionOf), next.value.map(definitionOf))) {
            merged = { from: adapter.columns, defs: catalogue, schema: before };
            return ok(false);
          }
          const had = new Set(before.flatMap(namesOf));
          const has = new Set(next.value.flatMap(namesOf));
          const used = [
            ...Object.values(extractStateRefs(api.getState())).flat(),
            ...(query.desired().aggregations ?? []).flatMap(({ by }) => by ?? []),
          ];
          const missing = used.find((name) => had.has(name) && !has.has(name));
          if (missing !== undefined) return invalid(`Column "${missing}" is in use.`);
          const normalized = columns.normalizeFor(next.value);
          if (!normalized.ok) return normalized;
          const visible = columns.validateVisible(normalized.value);
          if (!visible.ok) return visible;
          // A filter that its column can no longer answer would be dropped, and show more rows.
          const { capabilities } = adapter;
          const filters = query.columnFilters() ?? {};
          const unfit = normalized.value.find((column) => {
            const op = filters[column.id]?.op;
            return op && !getColumnFilterOperators({ column, capabilities }).includes(op);
          });
          if (unfit) return invalid(`Column "${unfit.id}" has a filter its new type cannot have.`);
          const filter = query.programmaticFilter();
          if (filter && checkFilter(filter, before, adapter).ok) {
            const valid = checkFilter(filter, next.value, adapter);
            if (!valid.ok) return valid;
          }
          columns.commit(normalized.value);
          const applied = query.change({}, { debounceMs: 0 });
          return applied.ok ? ok(true) : applied;
        };
        const applied = apply();
        if (!applied.ok) {
          catalogue = previous.catalogue;
          columns.commit(previous.normalized);
          return applied;
        }
        if (applied.value) store.update((s) => ({ ...s, columnLayout: columns.layout() }));
        return ok(undefined);
      },
    },
  };
};

/** The option that turns on search, filter slots, params and computed columns. */
export const querySurface = <TRow>(
  options: QuerySurfaceOptions<TRow> = {},
): QuerySurfaceModel<TRow> => ({
  create: (ctx, host) => createQuerySurface(ctx, host, options),
});
