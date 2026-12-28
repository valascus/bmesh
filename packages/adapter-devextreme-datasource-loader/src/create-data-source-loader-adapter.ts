import {
  assertDeclaredParts,
  composeSignals,
  createCallbackAdapter,
  mapHttpError,
  mapRequestError,
  paramsOf,
  releaseSignal,
  resolveCapabilities,
  UnsupportedQueryError,
  type CallbackAdapterConfig,
  type CallbackCapabilitiesInput,
} from "@bmesh/adapter-kit";
import {
  err,
  gridError,
  Operator,
  type Adapter,
  type ColumnDef,
  type GetRowsResult,
  type Query,
  type SearchSpec,
} from "@bmesh/core";
import { DataSourceLoaderHttpError } from "./http-store";
import type { DataSourceLoaderStore, LoadOptions } from "./load-options";
import { mapResult } from "./map-result";
import { defaultLoadOperators, type LoadFilterDialect } from "./translate-filter";
import { translateQuery } from "./translate-query";

/**
 * With the optional members of `Adapter` that the source has beside its rows, such as `exportRows`,
 * `subscribe`, `sourceId` or the selection methods: they are passed on as with `createCallbackAdapter`.
 */
export interface DataSourceLoaderAdapterConfig<TRow> extends Omit<
  CallbackAdapterConfig<TRow>,
  "columns" | "capabilities" | "getRows"
> {
  store: DataSourceLoaderStore;
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  timeoutMs?: number;
  /**
   * How your server says a filter. Every operator that it takes stands in its `operators`, also one
   * that `lowerNode` writes: the others are not offered. Default: `defaultLoadFilterDialect`.
   */
  filterDialect?: LoadFilterDialect;
  /**
   * What is added to the load options for a search, with `capabilities.search`. Without it the adapter
   * claims no search, and the grid sends one as a filter.
   */
  encodeSearch?: (search: SearchSpec) => LoadOptionsAddition;
  /** What is added to the load options for the `params` of a query. Without it such a query is refused. */
  encodeParams?: (params: NonNullable<Query<TRow>["params"]>) => LoadOptionsAddition;
}

/** Fields of the server's own, beside those of `LoadOptions`. */
export type LoadOptionsAddition = Readonly<Record<string, unknown>>;

/** The load options with the parts that only the app can map. Nothing is left out or replaced (INV-5). */
const withOwnParts = <TRow>(
  options: LoadOptions,
  query: Query<TRow>,
  { encodeSearch, encodeParams }: DataSourceLoaderAdapterConfig<TRow>,
): LoadOptions => {
  const params = paramsOf(query);
  if (params !== undefined && !encodeParams) {
    throw new UnsupportedQueryError(
      "This adapter has no `encodeParams`: the params cannot be sent.",
      params,
    );
  }
  const all: LoadOptions & Record<string, unknown> = { ...options };
  for (const addition of [
    query.search && encodeSearch?.(query.search),
    params && encodeParams?.(params),
  ]) {
    for (const [name, value] of Object.entries(addition ?? {})) {
      if (Object.hasOwn(all, name)) {
        throw new UnsupportedQueryError(`"${name}" is in the load options already.`, addition);
      }
      all[name] = value;
    }
  }
  return all;
};

/**
 * Build a DevExtreme DataSource-loader {@link Adapter} on top of
 * `@bmesh/adapter-kit`. Each `getRows` translates the core `Query` into
 * `LoadOptions` (a translation failure — e.g. an unsupported operator — surfaces
 * as a `validation` error), calls the structural {@link DataSourceLoaderStore}
 * seam, and maps the `LoadResultObject` back through `mapResult` (carrying the
 * T0.9 leaf `totalCount` / top-level `groupCount` split). A thrown store call
 * becomes an `aborted` error (the caller ended it), a `timeout` or a `network` error.
 */
export const createDataSourceLoaderAdapter = <TRow>(
  config: DataSourceLoaderAdapterConfig<TRow>,
): Adapter<TRow> => {
  const { filtering, search, ...own } = config.capabilities ?? {};
  const { filterDialect } = config;
  const sayable = filterDialect
    ? new Set([...Object.keys(filterDialect.operators), Operator.IsNull, Operator.IsNotNull])
    : defaultLoadOperators;
  // No control for what load options cannot say, whatever the app declared (INV-23).
  const capabilities: CallbackCapabilitiesInput = {
    ...own,
    ...(filtering && {
      filtering: {
        ...filtering,
        operators: (filtering.operators ?? []).filter((op) => sayable.has(op)),
      },
    }),
    ...(search && config.encodeSearch ? { search } : {}),
    // Load options cannot say where nulls go. An app that knows its server can declare "last".
    sorting: { nulls: "db-default", ...own.sorting },
    aggregations: { ...own.aggregations, byDimension: false },
    computedColumns: false,
  };
  const declared = resolveCapabilities(capabilities);

  const built: CallbackAdapterConfig<TRow> = {
    columns: config.columns,
    capabilities,
    getRows: async (query, ctx): Promise<GetRowsResult<TRow>> => {
      let loadOptions: LoadOptions;
      try {
        assertDeclaredParts(query, declared);
        loadOptions = withOwnParts(translateQuery(query, filterDialect), query, config);
      } catch (cause) {
        return err(
          gridError(
            "validation",
            cause instanceof Error ? cause.message : "Failed to translate the query.",
            cause,
          ),
        );
      }

      const signal = composeSignals([ctx.signal], config.timeoutMs);

      try {
        const loadCtx = signal ? { signal } : {};
        const result = await config.store.load(loadOptions, loadCtx);
        return mapResult<TRow>(result, query);
      } catch (cause) {
        if (!ctx.signal?.aborted && cause instanceof DataSourceLoaderHttpError) {
          return err(mapHttpError({ status: cause.status }, cause.body));
        }
        return err(mapRequestError(cause, { caller: ctx.signal, signal }));
      } finally {
        releaseSignal(signal);
      }
    },
  };
  // The other members of `Adapter` come from the config, with it as their `this`.
  return createCallbackAdapter<TRow>(built, config);
};
