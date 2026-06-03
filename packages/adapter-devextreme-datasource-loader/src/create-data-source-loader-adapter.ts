import {
  composeSignals,
  createCallbackAdapter,
  mapHttpError,
  type CallbackCapabilitiesInput,
} from "@hbfs-grid/adapter-kit";
import { err, gridError, type Adapter, type ColumnDef, type GetRowsResult } from "@hbfs-grid/core";
import { DataSourceLoaderHttpError } from "./http-store";
import type { DataSourceLoaderStore, LoadOptions } from "./load-options";
import { mapResult } from "./map-result";
import { translateQuery } from "./translate-query";

export interface DataSourceLoaderAdapterConfig<TRow> {
  store: DataSourceLoaderStore;
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  timeoutMs?: number;
}

/**
 * Build a DevExtreme DataSource-loader {@link Adapter} on top of
 * `@hbfs-grid/adapter-kit`. Each `getRows` translates the core `Query` into
 * `LoadOptions` (a translation failure — e.g. an unsupported operator — surfaces
 * as a `validation` error), calls the structural {@link DataSourceLoaderStore}
 * seam, and maps the `LoadResultObject` back through `mapResult` (carrying the
 * T0.9 leaf `totalCount` / top-level `groupCount` split). A thrown store call
 * becomes an `aborted` (if the signal aborted) or `network` error.
 */
export const createDataSourceLoaderAdapter = <TRow>(
  config: DataSourceLoaderAdapterConfig<TRow>,
): Adapter<TRow> =>
  createCallbackAdapter<TRow>({
    columns: config.columns,
    ...(config.capabilities ? { capabilities: config.capabilities } : {}),
    getRows: async (query, ctx): Promise<GetRowsResult<TRow>> => {
      let loadOptions: LoadOptions;
      try {
        loadOptions = translateQuery(query);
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
        if (ctx.signal?.aborted || signal?.aborted) {
          return err(gridError("aborted", "The query was aborted."));
        }
        if (cause instanceof DataSourceLoaderHttpError) {
          return err(mapHttpError({ status: cause.status }, cause.body));
        }
        return err(gridError("network", "DataSourceLoader request failed.", cause));
      }
    },
  });
