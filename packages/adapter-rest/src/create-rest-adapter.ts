import {
  buildGroupRows,
  composeSignals,
  createCallbackAdapter,
  mapHttpError,
  type CallbackCapabilitiesInput,
} from "@hbfs-grid/adapter-kit";
import {
  err,
  gridError,
  ok,
  type Adapter,
  type ColumnDef,
  type FilterExpr,
  type GetRowsResponse,
  type GetRowsResult,
  type Query,
} from "@hbfs-grid/core";
import { defaultMapResponse, type RestResponseEnvelope } from "./map-response";
import {
  defaultEncodeFilter,
  planRequest,
  type PlanRequestContext,
  type RequestPlan,
} from "./request-plan";

export interface RestAdapterConfig<TRow> {
  url: string;
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  mode?: "offset" | "cursor";
  fetch?: typeof globalThis.fetch;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  encodeFilter?: (filter: FilterExpr<TRow>) => unknown;
  planRequest?: (query: Query<TRow>, ctx: PlanRequestContext<TRow>) => RequestPlan;
  mapResponse?: (raw: unknown, query: Query<TRow>) => ReturnType<typeof defaultMapResponse<TRow>>;
  timeoutMs?: number;
}

const toResponse = <TRow>(
  envelope: RestResponseEnvelope<TRow>,
  query: Query<TRow>,
): GetRowsResult<TRow> => {
  const base: {
    totalCount?: number;
    groupCount?: number;
    nextCursor?: string;
    prevCursor?: string;
  } = {};
  if (typeof envelope.totalCount === "number") base.totalCount = envelope.totalCount;
  if (envelope.nextCursor) base.nextCursor = envelope.nextCursor;
  if (envelope.prevCursor) base.prevCursor = envelope.prevCursor;

  if (query.groupBy?.length) {
    if (typeof envelope.groupCount === "number") base.groupCount = envelope.groupCount;
    const aggregationKeys = (query.aggregations ?? []).map((clause) => clause.as);
    const groups = buildGroupRows<TRow>(envelope.groups ?? [], aggregationKeys);
    const response: GetRowsResponse<TRow> = { kind: "grouped", groups, ...base };
    return ok(response);
  }

  const response: GetRowsResponse<TRow> = { kind: "flat", rows: envelope.rows ?? [], ...base };
  return ok(response);
};

/**
 * Build a generic REST {@link Adapter} on top of `@hbfs-grid/adapter-kit`. Translates
 * a `Query` into a {@link RequestPlan} (POST a serialized query to `config.url`),
 * calls `fetch`, maps non-OK HTTP statuses to typed `GridError`s, and normalizes
 * the JSON body through `mapResponse` + the kit's group-tree reconstruction.
 * Every seam (`encodeFilter`, `planRequest`, `mapResponse`, `fetch`, `headers`,
 * `mode`, `timeoutMs`) is overridable.
 */
export const createRestAdapter = <TRow>(config: RestAdapterConfig<TRow>): Adapter<TRow> => {
  const fetchImpl = config.fetch ?? globalThis.fetch;
  const encodeFilter =
    config.encodeFilter ?? (defaultEncodeFilter as (f: FilterExpr<TRow>) => unknown);
  const plan = config.planRequest ?? planRequest;
  const mapResponse = config.mapResponse ?? defaultMapResponse;
  const capabilities: CallbackCapabilitiesInput = {
    ...config.capabilities,
    pagination: config.mode ?? config.capabilities?.pagination ?? "offset",
  };

  return createCallbackAdapter<TRow>({
    columns: config.columns,
    capabilities,
    getRows: async (query, ctx) => {
      const requestPlan = plan(query, { url: config.url, encodeFilter });
      const resolvedHeaders = config.headers ? await config.headers() : {};
      const headers = { ...resolvedHeaders, ...requestPlan.headers };
      const signal = composeSignals([ctx.signal], config.timeoutMs);

      let httpResponse: Response;
      try {
        const init: RequestInit = { method: requestPlan.method, headers };
        if (requestPlan.body !== undefined) init.body = requestPlan.body;
        if (signal) init.signal = signal;
        httpResponse = await fetchImpl(new Request(requestPlan.url, init));
      } catch (cause) {
        if (ctx.signal?.aborted) {
          return err(gridError("aborted", "The query was aborted."));
        }
        return err(gridError("network", "REST request failed.", cause));
      }

      if (!httpResponse.ok) {
        let body: unknown;
        try {
          body = await httpResponse.json();
        } catch {
          body = undefined;
        }
        return err(
          mapHttpError({ status: httpResponse.status, statusText: httpResponse.statusText }, body),
        );
      }

      let raw: unknown;
      try {
        raw = (await httpResponse.json()) as unknown;
      } catch (cause) {
        if (ctx.signal?.aborted) {
          return err(gridError("aborted", "The query was aborted."));
        }
        return err(gridError("adapter", "REST response body was not valid JSON.", cause));
      }
      const mapped = mapResponse(raw, query);
      if (!mapped.ok) {
        return mapped;
      }
      return toResponse(mapped.value, query);
    },
  });
};
