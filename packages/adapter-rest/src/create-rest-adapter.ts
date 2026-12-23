import {
  assertDeclaredParts,
  buildGroupRows,
  composeSignals,
  createCallbackAdapter,
  mapHttpError,
  resolveCapabilities,
  UnsupportedQueryError,
  type CallbackCapabilitiesInput,
} from "@bmesh/adapter-kit";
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
} from "@bmesh/core";
import { defaultMapResponse, type RestResponseEnvelope } from "./map-response";
import {
  defaultEncodeFilter,
  paramsOf,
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
  /** What the body says for a search. Default: as it is, with `capabilities.search`. */
  encodeSearch?: PlanRequestContext<TRow>["encodeSearch"];
  /** What the body says for the `params` of a query. Without it a query with params is refused. */
  encodeParams?: PlanRequestContext<TRow>["encodeParams"];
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
    aggregates?: NonNullable<RestResponseEnvelope<TRow>["aggregates"]>;
  } = {};
  if (envelope.aggregates && query.aggregations?.length) base.aggregates = envelope.aggregates;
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
 * Build a generic REST {@link Adapter} on top of `@bmesh/adapter-kit`. Translates
 * a `Query` into a {@link RequestPlan} (POST a serialized query to `config.url`),
 * calls `fetch`, maps non-OK HTTP statuses to typed `GridError`s, and normalizes
 * the JSON body through `mapResponse` + the kit's group-tree reconstruction.
 * Every seam (`encodeFilter`, `encodeSearch`, `encodeParams`, `planRequest`, `mapResponse`, `fetch`, `headers`,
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

  const declared = resolveCapabilities(capabilities);
  const planContext: PlanRequestContext<TRow> = {
    url: config.url,
    encodeFilter,
    ...(config.encodeSearch ? { encodeSearch: config.encodeSearch } : {}),
    ...(config.encodeParams ? { encodeParams: config.encodeParams } : {}),
  };

  return createCallbackAdapter<TRow>({
    columns: config.columns,
    capabilities,
    getRows: async (query, ctx) => {
      let requestPlan: RequestPlan;
      try {
        // Never left out in silence (INV-5). A `planRequest` of the app gets the whole query.
        if (!config.planRequest) {
          assertDeclaredParts(query, declared);
          if (paramsOf(query) !== undefined && !config.encodeParams) {
            throw new UnsupportedQueryError(
              "This adapter has no `encodeParams`: the params cannot be sent.",
              query.params,
            );
          }
        }
        requestPlan = plan(query, planContext);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "The query cannot be sent.";
        return err(gridError("validation", message, cause));
      }
      const resolvedHeaders = config.headers ? await config.headers() : {};
      const headers = { ...resolvedHeaders, ...requestPlan.headers };
      const signal = composeSignals([ctx.signal], config.timeoutMs);

      /** Why the signal ended the request; undefined when it did not (INV-14). */
      const stopped = () => {
        if (ctx.signal?.aborted) return err(gridError("aborted", "The query was aborted."));
        if (!signal?.aborted) return undefined;
        const timeout = gridError("timeout", "The request timed out.", signal.reason);
        return err({ ...timeout, retryable: true });
      };

      let httpResponse: Response;
      try {
        const init: RequestInit = { method: requestPlan.method, headers };
        if (requestPlan.body !== undefined) init.body = requestPlan.body;
        if (signal) init.signal = signal;
        httpResponse = await fetchImpl(new Request(requestPlan.url, init));
      } catch (cause) {
        return stopped() ?? err(gridError("network", "REST request failed.", cause));
      }

      if (!httpResponse.ok) {
        let body: unknown;
        try {
          body = await httpResponse.json();
        } catch {
          const stop = stopped();
          if (stop) return stop;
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
        return (
          stopped() ?? err(gridError("adapter", "REST response body was not valid JSON.", cause))
        );
      }
      const mapped = mapResponse(raw, query);
      if (!mapped.ok) {
        return mapped;
      }
      return toResponse(mapped.value, query);
    },
  });
};
