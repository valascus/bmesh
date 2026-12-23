import { assertJsonFilter, paramsOf, UnsupportedQueryError } from "@bmesh/adapter-kit";
import {
  Operator,
  type FilterExpr,
  type Predicate,
  type Query,
  type SearchSpec,
} from "@bmesh/core";

export interface RequestPlan {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface PlanRequestContext<TRow> {
  url: string;
  encodeFilter: (filter: FilterExpr<TRow>) => unknown;
  /** Without one the search is sent as it is. */
  encodeSearch?: (search: SearchSpec) => unknown;
  /** Without one the default plan leaves the params out: a `planRequest` that wraps it adds them itself. */
  encodeParams?: (params: NonNullable<Query<TRow>["params"]>) => unknown;
}

/**
 * Default filter encoder: pass the filter tree through verbatim into the request body. Throws an
 * `UnsupportedQueryError` for a value that JSON would lose, such as `undefined` or `NaN`.
 */
export const defaultEncodeFilter = <TRow>(filter: FilterExpr<TRow>): unknown => {
  assertJsonFilter(filter);
  return filter;
};

/**
 * Default request strategy (ADR-0013 / Phase 16). A *simple* read — an offset
 * range with at most a `sort`, and no filter, search, params, grouping, or aggregations — is a
 * cacheable, side-effect-free `GET` carrying `skip`/`take`/`sort` as query-string
 * parameters. Anything that needs a structured body (a `filter`, `search`,
 * `params`, `groupBy`, `aggregations`, or a cursor range) becomes a `POST` of a serialized `Query`,
 * with the offset `range` flattened to `{ skip, take }` (`{ range }` forwarded
 * verbatim for cursor pagination). The filter is run through `encodeFilter` so
 * callers can rewrite the tree for their backend.
 */
export const planRequest = <TRow>(
  query: Query<TRow>,
  ctx: PlanRequestContext<TRow>,
): RequestPlan => {
  const params = ctx.encodeParams && paramsOf(query);
  const needsBody =
    query.range.kind !== "offset" ||
    query.filter !== undefined ||
    query.search !== undefined ||
    params !== undefined ||
    !!query.computedColumns?.length ||
    !!query.groupBy?.length ||
    !!query.aggregations?.length;

  if (!needsBody && query.range.kind === "offset") {
    const inUrl = new URLSearchParams();
    inUrl.set("skip", String(query.range.offset));
    inUrl.set("take", String(query.range.limit));
    if (query.sort?.length) inUrl.set("sort", JSON.stringify(query.sort));
    return {
      method: "GET",
      url: `${ctx.url}?${inUrl.toString()}`,
    };
  }

  const body: Record<string, unknown> = {};

  if (query.range.kind === "offset") {
    body.skip = query.range.offset;
    body.take = query.range.limit;
  } else {
    body.range = query.range;
  }

  if (query.filter !== undefined) body.filter = ctx.encodeFilter(query.filter);
  if (query.search !== undefined) {
    body.search = ctx.encodeSearch ? ctx.encodeSearch(query.search) : query.search;
  }
  if (params !== undefined) body.params = ctx.encodeParams!(params);
  if (query.sort?.length) body.sort = query.sort;
  if (query.groupBy?.length) body.groupBy = query.groupBy;
  if (query.aggregations?.length) body.aggregations = query.aggregations;

  if (query.computedColumns?.length) body.computedColumns = query.computedColumns;

  return {
    method: "POST",
    url: ctx.url,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
};

/** The text of one value; refuses what the server could not read back. */
const paramText = (value: unknown, node: unknown): string => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return String(value);
  }
  throw new UnsupportedQueryError("This filter value cannot be a query parameter.", node);
};

/** "Is null" said as a comparison, as the grid does to open the group without a value. */
const nullOperators: Partial<Record<Operator, Operator>> = {
  [Operator.Eq]: Operator.IsNull,
  [Operator.Neq]: Operator.IsNotNull,
};

const predicateToParam = <TRow>(predicate: Predicate<TRow>): [string, string] => {
  const { field, value } = predicate;
  const op = (value === null && nullOperators[predicate.op]) || predicate.op;
  const key = `filter.${String(field)}.${op}`;
  if (op === Operator.IsNull || op === Operator.IsNotNull) return [key, ""];
  if (!Array.isArray(value)) return [key, paramText(value, { field, op, value })];
  const texts = value.map((item) => paramText(item, { field, op, value }));
  if (texts.length === 0 || texts.some((text) => text.includes(","))) {
    throw new UnsupportedQueryError(
      "A list as a query parameter needs values, and none with a comma.",
      { field, op, value },
    );
  }
  return [key, texts.join(",")];
};

/**
 * Opt-in helper: flatten a filter of conditions that all have to hold into dotted query parameters
 * (`filter.status.eq=open`), for backends that prefer flat params over a JSON body. A list is joined with
 * commas, and `eq null` is `isNull`. Throws an `UnsupportedQueryError` for all that has no such form, because a server that never
 * hears of it returns more rows (INV-5): `or` and `not`, `false`, `id-in`, `null` with any other operator,
 * and two conditions with the same field and operator. Called in a `planRequest`, the adapter answers with a
 * `validation` error; use the JSON body for such a filter.
 */
export const flattenFilterParams = <TRow>(filter: FilterExpr<TRow>): Record<string, string> => {
  const params = new Map<string, string>();
  const visit = (node: FilterExpr<TRow>): void => {
    if (node.kind === "and" || (node.kind === "or" && node.children.length === 1)) {
      for (const child of node.children) visit(child);
      return;
    }
    if (node.kind !== "predicate") {
      throw new UnsupportedQueryError(`A "${node.kind}" filter has no query parameter.`, node);
    }
    const [key, value] = predicateToParam(node.predicate);
    if ((params.get(key) ?? value) !== value) {
      throw new UnsupportedQueryError(`Two conditions need the query parameter "${key}".`, filter);
    }
    params.set(key, value);
  };
  visit(filter);
  return Object.fromEntries(params);
};
