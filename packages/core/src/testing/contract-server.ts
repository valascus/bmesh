import { Hono } from "hono";
import type { GetRowsResponse } from "../adapter/adapter";
import type { GridError } from "../adapter/errors";
import type {
  AggregationClause,
  FilterExpr,
  GroupClause,
  Predicate,
  Query,
  SortClause,
} from "../adapter/query";
import { Operator } from "../filtering/operators";
import type { GroupRow } from "../grouping/group-rows";
import {
  InMemoryAdapter,
  type InMemoryAdapterOptions,
} from "../in-memory-adapter/in-memory-adapter";
import { contractColumns, contractRows, type ContractRow } from "./adapter-contract";

/**
 * Test/dev-only HTTP fixture server over a fixed row set, backed by an
 * {@link InMemoryAdapter} so every query goes through the same engine the
 * adapter-contract suite exercises. It exposes two wire shapes the shipped
 * adapters target:
 *
 * - `POST /rest/rows` — the generic REST envelope (`@bmesh/adapter-rest`):
 *   a JSON body of `{ skip, take, sort, filter, groupBy, aggregations }`
 *   (a serialized core `Query` minus the structural `range`) returning
 *   `{ rows | groups, totalCount?, groupCount? }`.
 * - `POST /load` — the DevExtreme `loadOptions` shape
 *   (`@bmesh/adapter-devextreme-datasource-loader`): a `LoadOptions` body
 *   returning a `LoadResultObject` (`{ data, totalCount?, groupCount? }`).
 *
 * Hono ships no Node server here; drive it via `server.app.request(...)`
 * (the Fetch-style test interface) or mount it on any runtime. It is never
 * imported by the runtime entry of `@bmesh/core`.
 */

// --- Wire shapes -----------------------------------------------------------

export interface RestRowsRequest<TRow> {
  skip?: number;
  take?: number;
  sort?: readonly SortClause<TRow>[];
  filter?: FilterExpr<TRow>;
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
}

export interface RestGroupEnvelope {
  key: unknown;
  field: string;
  rowCount: number;
  aggregations: Record<string, unknown>;
}

export interface RestRowsResponse<TRow> {
  rows?: readonly TRow[];
  groups?: readonly RestGroupEnvelope[];
  totalCount?: number;
  groupCount?: number;
}

export interface LoadSortDescriptor {
  selector: string;
  desc?: boolean;
}

export interface LoadGroupDescriptor {
  selector: string;
  desc?: boolean;
}

export interface LoadSummaryDescriptor {
  selector?: string;
  summaryType: "sum" | "avg" | "min" | "max" | "count";
}

/** Binary `[selector, operator, value]` or a nested `and`/`or` group. */
export type LoadFilter =
  | readonly [string, string, unknown]
  | readonly (LoadFilter | "and" | "or")[];

export interface LoadOptions {
  skip?: number;
  take?: number;
  sort?: readonly LoadSortDescriptor[];
  filter?: LoadFilter;
  group?: readonly LoadGroupDescriptor[];
  groupSummary?: readonly LoadSummaryDescriptor[];
  requireTotalCount?: boolean;
  requireGroupCount?: boolean;
}

export interface LoadGroupItem {
  key: unknown;
  count?: number;
  summary?: readonly unknown[];
  items: readonly unknown[] | readonly LoadGroupItem[] | null;
}

export interface LoadResultObject {
  data: readonly unknown[] | readonly LoadGroupItem[];
  totalCount?: number;
  groupCount?: number;
}

export interface ContractServer<TRow> {
  readonly app: Hono;
  readonly adapter: InMemoryAdapter<TRow>;
}

const FULL_RANGE_LIMIT = Number.MAX_SAFE_INTEGER;

const offsetRange = (
  skip: number | undefined,
  take: number | undefined,
): Query<never>["range"] => ({
  kind: "offset",
  offset: skip ?? 0,
  limit: take ?? FULL_RANGE_LIMIT,
});

const httpStatusForError = (error: GridError): 400 | 408 | 502 | 500 => {
  switch (error.kind) {
    case "validation":
      return 400;
    case "aborted":
      return 408;
    case "network":
      return 502;
    default:
      return 500;
  }
};

// --- loadOptions filter translation ---------------------------------------

const operatorByLoadToken: Record<string, Operator> = {
  "=": Operator.Eq,
  "<>": Operator.Neq,
  ">": Operator.Gt,
  ">=": Operator.Gte,
  "<": Operator.Lt,
  "<=": Operator.Lte,
  contains: Operator.Contains,
  startswith: Operator.StartsWith,
  endswith: Operator.EndsWith,
};

const isBinaryFilter = (filter: LoadFilter): filter is readonly [string, string, unknown] =>
  filter.length === 3 && typeof filter[0] === "string" && typeof filter[1] === "string";

const translateLoadFilter = <TRow>(filter: LoadFilter): FilterExpr<TRow> => {
  if (isBinaryFilter(filter)) {
    const [selector, token, value] = filter;
    const op = operatorByLoadToken[token.toLowerCase()];
    if (op === undefined) {
      throw new Error(`Unsupported loadOptions filter operator "${token}".`);
    }
    const predicate: Predicate<TRow> = {
      field: selector as Predicate<TRow>["field"],
      op,
      value,
    };
    return { kind: "predicate", predicate };
  }

  // Combinator array: [expr, "and"|"or", expr, ...]; the joiner determines the kind.
  const joiner = filter.find((entry): entry is "and" | "or" => entry === "and" || entry === "or");
  const children = filter
    .filter((entry): entry is LoadFilter => entry !== "and" && entry !== "or")
    .map((entry) => translateLoadFilter<TRow>(entry));
  return { kind: joiner === "or" ? "or" : "and", children };
};

const translateLoadOptions = <TRow>(options: LoadOptions): Query<TRow> => {
  const query: Query<TRow> = { range: offsetRange(options.skip, options.take) };
  if (options.sort && options.sort.length > 0) {
    query.sort = options.sort.map(
      (descriptor): SortClause<TRow> => ({
        field: descriptor.selector as SortClause<TRow>["field"],
        direction: descriptor.desc ? "desc" : "asc",
      }),
    );
  }
  if (options.filter) {
    query.filter = translateLoadFilter<TRow>(options.filter);
  }
  if (options.group && options.group.length > 0) {
    query.groupBy = options.group.map(
      (descriptor): GroupClause<TRow> => ({
        field: descriptor.selector as GroupClause<TRow>["field"],
        direction: descriptor.desc ? "desc" : "asc",
      }),
    );
    if (options.groupSummary && options.groupSummary.length > 0) {
      query.aggregations = options.groupSummary.map(
        (descriptor, index): AggregationClause<TRow> => {
          const clause: AggregationClause<TRow> = {
            function: descriptor.summaryType,
            as: descriptor.selector
              ? `${descriptor.summaryType}_${descriptor.selector}`
              : `summary_${index}`,
          };
          const selector: string | undefined = descriptor.selector;
          if (selector !== undefined) {
            clause.field = selector as NonNullable<AggregationClause<TRow>["field"]>;
          }
          return clause;
        },
      );
    }
  }
  return query;
};

// --- Response mappers ------------------------------------------------------

const toRestGroup = <TRow>(group: GroupRow<TRow>): RestGroupEnvelope => ({
  key: group.key,
  field: group.field,
  rowCount: group.rowCount,
  aggregations: { ...group.aggregations },
});

/**
 * Logical leaf-row count for a grouped level, derived by summing each top-level
 * group's `rowCount`. Since the T0.9 split landed, the InMemory adapter populates
 * `response.totalCount` with the leaf-row count and `response.groupCount` with the
 * top-level group count directly, so the mappers below read those fields first and
 * fall back to this recompute only when the adapter omits them.
 */
const leafRowCount = <TRow>(groups: readonly GroupRow<TRow>[]): number =>
  groups.reduce((total, group) => total + group.rowCount, 0);

const toRestResponse = <TRow>(response: GetRowsResponse<TRow>): RestRowsResponse<TRow> => {
  if (response.kind === "grouped") {
    return {
      groups: response.groups.map((group) => toRestGroup(group)),
      totalCount: response.totalCount ?? leafRowCount(response.groups),
      groupCount: response.groupCount ?? response.groups.length,
    };
  }
  return {
    rows: response.rows,
    ...(response.totalCount !== undefined ? { totalCount: response.totalCount } : {}),
  };
};

const toLoadGroupItem = <TRow>(
  group: GroupRow<TRow>,
  summaryOrder: readonly string[],
): LoadGroupItem => {
  const summary = summaryOrder.map((key) => group.aggregations[key] ?? null);
  const children = group.children;
  const items: LoadGroupItem["items"] =
    children === undefined
      ? null
      : children.kind === "groups"
        ? children.groups.map((child) => toLoadGroupItem(child, summaryOrder))
        : [...children.rows];
  return {
    key: group.key,
    count: group.rowCount,
    ...(summaryOrder.length > 0 ? { summary } : {}),
    items,
  };
};

const toLoadResult = <TRow>(
  response: GetRowsResponse<TRow>,
  options: LoadOptions,
  query: Query<TRow>,
): LoadResultObject => {
  if (response.kind === "grouped") {
    const summaryOrder = (query.aggregations ?? []).map((clause) => clause.as);
    const result: LoadResultObject = {
      data: response.groups.map((group) => toLoadGroupItem(group, summaryOrder)),
    };
    if (options.requireTotalCount) {
      result.totalCount = response.totalCount ?? leafRowCount(response.groups);
    }
    if (options.requireGroupCount) {
      result.groupCount = response.groupCount ?? response.groups.length;
    }
    return result;
  }
  const result: LoadResultObject = { data: response.rows };
  if (options.requireTotalCount && response.totalCount !== undefined) {
    result.totalCount = response.totalCount;
  }
  return result;
};

// --- Factory ---------------------------------------------------------------

export type ContractServerOptions<TRow> = Omit<InMemoryAdapterOptions<TRow>, "pagination">;

/**
 * Build a Hono fixture server over `contractRows` (or a caller-supplied row set
 * + schema). Always offset-paginated. Returns the `Hono` app plus the backing
 * adapter so a caller can mutate the dataset via `adapter.setData(...)`.
 */
export function createContractServer(): ContractServer<ContractRow>;
export function createContractServer<TRow>(
  options: ContractServerOptions<TRow>,
): ContractServer<TRow>;
export function createContractServer<TRow>(
  options?: ContractServerOptions<TRow>,
): ContractServer<TRow> | ContractServer<ContractRow> {
  if (options === undefined) {
    return buildServer<ContractRow>({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
    });
  }
  return buildServer<TRow>(options);
}

const buildServer = <TRow>(options: ContractServerOptions<TRow>): ContractServer<TRow> => {
  const adapter = new InMemoryAdapter<TRow>({
    // The REST and DevExtreme envelopes nest the whole tree.
    groupChildren: "inline",
    ...options,
    pagination: "offset",
  });
  const app = new Hono();

  app.post("/rest/rows", async (context) => {
    const requestBody = (await context.req.json().catch(() => ({}))) as RestRowsRequest<TRow>;
    const query: Query<TRow> = { range: offsetRange(requestBody.skip, requestBody.take) };
    if (requestBody.sort) query.sort = requestBody.sort;
    if (requestBody.filter) query.filter = requestBody.filter;
    if (requestBody.groupBy) query.groupBy = requestBody.groupBy;
    if (requestBody.aggregations) query.aggregations = requestBody.aggregations;

    const result = await adapter.getRows(query);
    if (!result.ok) {
      return context.json({ error: result.error }, httpStatusForError(result.error));
    }
    return context.json(toRestResponse(result.value));
  });

  app.post("/load", async (context) => {
    const options_ = (await context.req.json().catch(() => ({}))) as LoadOptions;
    let query: Query<TRow>;
    try {
      query = translateLoadOptions<TRow>(options_);
    } catch (cause) {
      return context.json(
        { error: { kind: "validation", message: (cause as Error).message } },
        400,
      );
    }
    const result = await adapter.getRows(query);
    if (!result.ok) {
      return context.json({ error: result.error }, httpStatusForError(result.error));
    }
    return context.json(toLoadResult(result.value, options_, query));
  });

  return { app, adapter };
};
