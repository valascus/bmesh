import { createCallbackAdapter } from "@hbfs-grid/adapter-kit";
import {
  adapterContract,
  contractColumns,
  createContractServer,
  type ContractRow,
} from "@hbfs-grid/adapter-kit/testing";
import { ok, Operator, type Adapter, type ColumnDef, type Query } from "@hbfs-grid/core";
import { createRestAdapter, type PlanRequestContext, type RequestPlan } from "./index";

const server = createContractServer();

// Route the adapter's fetch through the in-process Hono fixture. The adapter
// POSTs a serialized Query to `/rest/rows`; the fixture replies with the REST
// envelope `{ rows | groups, totalCount?, groupCount? }`.
const fetchAgainstFixture: typeof globalThis.fetch = (input, init) => {
  const request = new Request(input as Request | string | URL, init);
  return Promise.resolve(server.app.request(request));
};

// The Hono fixture only serves `POST /rest/rows`; the default `planRequest` now
// GETs simple offset reads (ADR-0013). Force POST for every read so the contract
// runs against the single fixture route.
const forcePost = <TRow>(query: Query<TRow>, ctx: PlanRequestContext<TRow>): RequestPlan => {
  const body: Record<string, unknown> = {};
  if (query.range.kind === "offset") {
    body.skip = query.range.offset;
    body.take = query.range.limit;
  } else {
    body.range = query.range;
  }
  if (query.filter !== undefined) body.filter = ctx.encodeFilter(query.filter);
  if (query.sort?.length) body.sort = query.sort;
  if (query.groupBy?.length) body.groupBy = query.groupBy;
  if (query.aggregations?.length) body.aggregations = query.aggregations;
  return {
    method: "POST",
    url: ctx.url,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
};

const createBaseAdapter = (): Adapter<ContractRow> =>
  createRestAdapter<ContractRow>({
    url: "http://fixture/rest/rows",
    columns: contractColumns as ColumnDef<ContractRow>[],
    capabilities: {
      filtering: { enabled: true, operators: [Operator.Eq] },
      sorting: { enabled: true, multi: true },
      grouping: { enabled: true },
      aggregations: { enabled: true, functions: ["sum"] },
      totalCount: "exact",
    },
    fetch: fetchAgainstFixture,
    planRequest: forcePost,
  });

adapterContract("RestAdapter contract (over Hono fixture)", createBaseAdapter);

// Variant that DOES implement exportRows, so the export contract blocks
// (all-filtered scope + pre-aborted abort) are actually exercised rather than
// skipped. CSV is produced from a full-scope read against the same fixture.
const csvField = (value: unknown): string => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const createExportingAdapter = (): Adapter<ContractRow> => {
  const base = createBaseAdapter();
  return createCallbackAdapter<ContractRow>({
    columns: contractColumns as ColumnDef<ContractRow>[],
    capabilities: {
      filtering: { enabled: true, operators: [Operator.Eq] },
      sorting: { enabled: true, multi: true },
      grouping: { enabled: true },
      aggregations: { enabled: true, functions: ["sum"] },
      totalCount: "exact",
      exportFormats: ["csv"],
    },
    getRows: (query, ctx) => base.getRows(query, ctx),
    exportRows: async (request, ctx) => {
      const query: Query<ContractRow> = {
        range: { kind: "offset", offset: 0, limit: Number.MAX_SAFE_INTEGER },
      };
      if (request.filter) query.filter = request.filter;
      if (request.sort) query.sort = request.sort;
      const result = await base.getRows(query, ctx);
      if (!result.ok) return result;
      const rows = result.value.kind === "flat" ? result.value.rows : [];
      const header = ["id", "status", "amount"];
      const lines = [header.join(",")];
      for (const row of rows) {
        lines.push([csvField(row.id), csvField(row.status), csvField(row.amount)].join(","));
      }
      return ok(lines.join("\n"));
    },
  });
};

adapterContract("RestAdapter contract (with exportRows)", createExportingAdapter);
