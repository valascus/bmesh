/**
 * Search, filter slots, params and computed columns (master plan §7.11, §8.2, §8.3, D-16, D-17).
 *
 * The query controller owns the state (`SurfaceState`) with the other facets, so one debounce, one
 * flush and one commit serve them all. This module turns that state into the query: it ANDs the
 * slots, resolves the searched fields, lowers a search the adapter does not have, and picks the
 * computed columns to request.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, SearchSpec } from "../adapter/query";
import { isFieldBackedColumn, type ColumnDef, type Field } from "../columns/column-def";
import { getColumnFilterOperators } from "../filtering/column-filter-model";
import { validateFilter } from "../filtering/evaluate-filter";
import { Operator } from "../filtering/operators";
import type { ViewQuery } from "../grid/internal/seams";
import { canonicalRepr } from "../grid/query-key";
import { resolveColumnValues } from "../values/column-values-model";
import { canonicalQueryKey } from "./canonical-key";
import { computedColumnDef } from "./computed-column-def";
import type {
  ComputedColumnDef,
  FilterSlots,
  QueryParams,
  QuerySurface,
  QuerySurfaceDeps,
  QuerySurfaceModel,
  ResolvedQuery,
  SurfaceState,
} from "./query-surface-model";
import { programmaticFilterFieldIds } from "./state-refs";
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

const invalid = (message: string): AdapterResult<never> => err(gridError("validation", message));

const isComputed = <TRow>(column: ColumnDef<TRow>): boolean => column.source?.kind === "computed";

const and = <TRow>(
  parts: readonly (FilterExpr<TRow> | undefined)[],
): FilterExpr<TRow> | undefined => {
  const children = parts.filter((part) => part !== undefined);
  return children.length > 1 ? { kind: "and", children } : children[0];
};

/** What a query can call these columns: their ids and fields. */
const namesOf = <TRow>(columns: readonly ColumnDef<TRow>[]): ReadonlySet<string> =>
  new Set(columns.flatMap((c) => (isFieldBackedColumn(c) ? [c.id, c.field] : [c.id])));

/** The columns as `validateFilter` sees them: one that only the server knows is found by its key. */
const queryable = <TRow>(schema: readonly ColumnDef<TRow>[]): readonly ColumnDef<TRow>[] =>
  schema.map((column) => {
    const { serverKey } = resolveColumnValues(column);
    return isFieldBackedColumn(column) || column.filterValue || serverKey === undefined
      ? column
      : ({ ...column, field: serverKey } as ColumnDef<TRow>);
  });

const createQuerySurface = <TRow>(
  deps: QuerySurfaceDeps<TRow>,
  options: QuerySurfaceOptions<TRow>,
): QuerySurface<TRow> => {
  const { ctx } = deps;
  /** `undefined`: the computed columns of the adapter's own schema. */
  let catalogue = options.computedColumns;
  let merged:
    | {
        from: readonly ColumnDef<TRow>[];
        defs: typeof catalogue;
        schema: readonly ColumnDef<TRow>[];
      }
    | undefined;

  // ─── Computed columns ─────────────────────────────────────────────────────────
  const schemaFor: QuerySurface<TRow>["schemaFor"] = (columns, capabilities) => {
    if (catalogue === undefined) return ok(columns);
    if (catalogue.length > 0 && capabilities.computedColumns !== true) {
      return invalid("This adapter does not support computed columns.");
    }
    const defs = new Map(catalogue.map((def) => [def.id, def]));
    if (defs.size < catalogue.length) return invalid("Two computed columns have the same id.");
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
      if (def.id === "" || def.dataType === "actions") {
        return invalid(`"${def.id}" cannot be a computed column.`);
      }
      schema.push(computedColumnDef(def));
    }
    return ok(schema);
  };

  const schema = (): readonly ColumnDef<TRow>[] => {
    const { columns } = ctx.adapter();
    if (merged?.from !== columns || merged.defs !== catalogue) {
      const next = schemaFor(columns, ctx.capabilities());
      // Checked before the adapter or the catalogue was replaced.
      merged = { from: columns, defs: catalogue, schema: next.ok ? next.value : columns };
    }
    return merged.schema;
  };

  // ─── The query ────────────────────────────────────────────────────────────────
  const keyOf = (query: ViewQuery<TRow>): string | undefined => {
    const key = canonicalQueryKey(query, { for: "totals" });
    return key.ok ? key.value : undefined;
  };

  /** The computed columns, by id or by the key that is searched, that a query asks for. */
  const askedFor = (query: ViewQuery<TRow> | undefined): ReadonlySet<string> =>
    new Set([...(query?.computedColumns ?? []).map((c) => c.id), ...(query?.search?.fields ?? [])]);

  const resolve: QuerySurface<TRow>["resolve"] = (query, state, base, target = {}) => {
    const {
      schema: columns = schema(),
      capabilities = ctx.capabilities(),
      local = ctx.adapter().local === true,
      hidden = deps.columns().columnsState().hidden,
    } = target;
    const slots = Object.values(state.slots);
    if (slots.length > 0) {
      const context = { columns: queryable(columns), capabilities };
      for (const slot of slots) {
        const valid = validateFilter(slot, context);
        if (!valid.ok) return valid;
      }
    }
    const filter = and([query.filter, ...slots]);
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
        ({ id, column, serverKey = id }) =>
          !isComputed(column) ||
          !hidden.includes(id) ||
          used.has(id) ||
          used.has(serverKey) ||
          (keep && (before.has(id) || before.has(serverKey))),
      );
      const computedColumns = wanted
        .flatMap(({ id, column: { source, type } }) =>
          computes && source ? [{ id, expression: source.expression, dataType: type }] : [],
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
        if (fields.length === 0) return invalid("No column of this grid can be searched.");
        search = { text: state.text, fields, mode: "contains" };
        if (!searching) {
          const children = fields.map(
            (field): FilterExpr<TRow> => ({
              kind: "predicate",
              predicate: { field: field as Field<TRow>, op: Operator.Contains, value: state.text },
            }),
          );
          lowered = children.length > 1 ? { kind: "or", children } : children[0];
        }
      }
      return ok({
        facets: viewFacets({ filter, search }),
        viewQuery: viewFacets({
          ...query,
          filter: and([filter, lowered]),
          search: searching ? search : undefined,
          params: state.params,
          computedColumns: computedColumns.length > 0 ? computedColumns : undefined,
        }),
      });
    };

    // A computed column that was hidden stays in the query until something else changes it: hiding
    // a column never fetches (D-17, E-175).
    if (before.size > 0 && base) {
      const kept = build(true);
      if (kept.ok && keyOf(kept.value.viewQuery) === keyOf(base)) return kept;
    }
    return build(false);
  };

  // Showing a computed column that the query does not ask for changes the query.
  ctx.events.columnsChange.observable.subscribe(({ kind, columnIds }) => {
    if (kind !== "hidden" || deps.isDestroyed()) return;
    if (!ctx.capabilities().computedColumns && deps.query().surface().text === "") return;
    const { hidden } = deps.columns().columnsState();
    const asked = askedFor(deps.query().desired());
    const shown = schema().some(
      (column) =>
        isComputed(column) &&
        columnIds.includes(column.id) &&
        !hidden.includes(column.id) &&
        !asked.has(column.id),
    );
    if (shown) deps.query().change({}, { debounceMs: 0 });
  });

  // ─── Setters ──────────────────────────────────────────────────────────────────
  const change = (patch: Partial<SurfaceState<TRow>>, debounceMs = 0): AdapterResult<void> =>
    deps.query().change(
      { surface: { ...deps.query().surface(), ...patch } },
      // A grid that is not running has nothing to wait for: its first request has the change.
      { debounceMs: ctx.isLive() ? debounceMs : 0 },
    );

  return {
    initial: {
      slots: options.filterSlots ?? {},
      text: "",
      params: options.params,
    },
    schemaFor,
    schema,
    resolve,
    api: {
      setSearch(input) {
        const text = input.trim();
        if (text === deps.query().surface().text && !deps.isDestroyed()) return ok(undefined);
        const wait = ctx.adapter().local === true ? 0 : REMOTE_SEARCH_DEBOUNCE_MS;
        return change({ text }, options.searchDebounceMs ?? wait);
      },
      getSearch: () => deps.query().search(),
      flushQuery() {
        if (deps.isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
        deps.query().flush();
        return ok(undefined);
      },
      setFilterSlot(name, filter, o) {
        if (name === "view" || name === "search") {
          const setter = name === "view" ? "setColumnFilter" : "setSearch";
          return invalid(`Use ${setter} for the "${name}" slot.`);
        }
        const { [name]: _previous, ...others } = deps.query().surface().slots;
        const slots = filter === undefined ? others : { ...others, [name]: filter };
        return change({ slots }, o?.debounce === true ? deps.filterDebounceMs : 0);
      },
      getFilterSlots: () => deps.query().surface().slots,
      validateFilter: (filter) =>
        validateFilter(filter, {
          columns: queryable(schema()),
          capabilities: ctx.capabilities(),
        }),
      setParams: (params) =>
        change({ params: Object.keys(params).length > 0 ? params : undefined }),
      getParams: () => deps.query().surface().params,
      setComputedColumns(defs) {
        if (deps.isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
        if (catalogue && canonicalRepr(catalogue) === canonicalRepr(defs)) return ok(undefined);
        const columns = deps.columns();
        const previous = { catalogue, normalized: columns.columns() };
        const had = namesOf(schema());
        catalogue = [...defs];
        const apply = (): AdapterResult<void> => {
          const next = schemaFor(ctx.adapter().columns, ctx.capabilities());
          if (!next.ok) return next;
          const has = namesOf(next.value);
          const used = Object.values(deps.stateRefs()).flat();
          const missing = used.find((name) => had.has(name) && !has.has(name));
          if (missing !== undefined) return invalid(`Column "${missing}" is in use.`);
          const normalized = columns.normalizeFor(next.value);
          if (!normalized.ok) return normalized;
          const visible = columns.validateVisible(columns.columnsState(), normalized.value);
          if (!visible.ok) return visible;
          columns.commit(normalized.value);
          return deps.query().change({}, { debounceMs: 0 });
        };
        const applied = apply();
        if (applied.ok) deps.columnsReplaced();
        else {
          catalogue = previous.catalogue;
          columns.commit(previous.normalized);
        }
        return applied;
      },
    },
  };
};

/** The option that turns on search, filter slots, params and computed columns. */
export const querySurface = <TRow>(
  options: QuerySurfaceOptions<TRow> = {},
): QuerySurfaceModel<TRow> => ({ create: (deps) => createQuerySurface(deps, options) });
