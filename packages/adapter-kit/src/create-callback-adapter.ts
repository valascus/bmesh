import {
  err,
  gridError,
  type Adapter,
  type AdapterResult,
  type ColumnDef,
  type ExportRequest,
  type GetRowsResult,
  type PatchObserver,
  type Query,
} from "@hbfs-grid/core";
import { resolveCapabilities, type CallbackCapabilitiesInput } from "./capabilities";

export interface CallbackAdapterConfig<TRow> {
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  getRows: (query: Query<TRow>, ctx: { signal?: AbortSignal }) => Promise<GetRowsResult<TRow>>;
  exportRows?: (
    request: ExportRequest<TRow>,
    ctx: { signal?: AbortSignal },
  ) => Promise<AdapterResult<Blob | string | Uint8Array>>;
  subscribe?: (observer: PatchObserver<TRow>) => () => void;
}

/**
 * Build an {@link Adapter} from one callback per operation. Capabilities default
 * conservatively (read-only, offset, no count) and are deep-merged from the
 * supplied input. A pre-aborted signal short-circuits before the callback runs.
 * `subscribe`/`exportRows` are wired only when supplied so
 * `exactOptionalPropertyTypes` never sees an explicit `undefined`.
 */
export const createCallbackAdapter = <TRow>(config: CallbackAdapterConfig<TRow>): Adapter<TRow> => {
  const capabilities = resolveCapabilities(config.capabilities);

  const adapter: Adapter<TRow> = {
    capabilities,
    columns: config.columns,
    getRows: async (query, ctx = {}) => {
      if (ctx.signal?.aborted) {
        return err(gridError("aborted", "The query was aborted."));
      }
      return config.getRows(query, ctx);
    },
  };

  if (config.subscribe) {
    adapter.subscribe = config.subscribe;
  }
  if (config.exportRows) {
    const exportRows = config.exportRows;
    adapter.exportRows = async (request, ctx = {}) => {
      if (ctx.signal?.aborted) {
        return err(gridError("aborted", "The export was aborted."));
      }
      return exportRows(request, ctx);
    };
  }

  return adapter;
};
