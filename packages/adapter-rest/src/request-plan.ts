import type { FilterExpr, Predicate, Query } from "@hbfs-grid/core";

export interface RequestPlan {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface PlanRequestContext<TRow> {
  url: string;
  encodeFilter: (filter: FilterExpr<TRow>) => unknown;
}

/** Default filter encoder: pass the filter tree through verbatim into the request body. */
export const defaultEncodeFilter = <TRow>(filter: FilterExpr<TRow>): unknown => filter;

/**
 * Default request strategy (ADR-0013 / Phase 16). A *simple* read — an offset
 * range with at most a `sort`, and no filter, grouping, or aggregations — is a
 * cacheable, side-effect-free `GET` carrying `skip`/`take`/`sort` as query-string
 * parameters. Anything that needs a structured body (a `filter`, `groupBy`,
 * `aggregations`, or a cursor range) becomes a `POST` of a serialized `Query`,
 * with the offset `range` flattened to `{ skip, take }` (`{ range }` forwarded
 * verbatim for cursor pagination). The filter is run through `encodeFilter` so
 * callers can rewrite the tree for their backend.
 */
export const planRequest = <TRow>(
  query: Query<TRow>,
  ctx: PlanRequestContext<TRow>,
): RequestPlan => {
  const needsBody =
    query.range.kind !== "offset" ||
    query.filter !== undefined ||
    !!query.groupBy?.length ||
    !!query.aggregations?.length;

  if (!needsBody && query.range.kind === "offset") {
    const params = new URLSearchParams();
    params.set("skip", String(query.range.offset));
    params.set("take", String(query.range.limit));
    if (query.sort?.length) params.set("sort", JSON.stringify(query.sort));
    return {
      method: "GET",
      url: `${ctx.url}?${params.toString()}`,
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

const predicateToParam = <TRow>(predicate: Predicate<TRow>): [string, string] => {
  const value = predicate.value === undefined ? "" : String(predicate.value);
  return [`filter.${String(predicate.field)}.${predicate.op}`, value];
};

/**
 * Opt-in helper: flatten a single-predicate or shallow-`and` filter tree into
 * dotted query parameters, for backends that prefer flat params over a JSON body.
 * Nested `or`/`not` branches are not flattened (callers should fall back to the
 * body for those).
 */
export const flattenFilterParams = <TRow>(filter: FilterExpr<TRow>): Record<string, string> => {
  const params: Record<string, string> = {};
  const visit = (node: FilterExpr<TRow>): void => {
    if (node.kind === "predicate") {
      const [key, value] = predicateToParam(node.predicate);
      params[key] = value;
    } else if (node.kind === "and") {
      for (const child of node.children) visit(child);
    }
  };
  visit(filter);
  return params;
};
