import { Operator, type AdapterCapabilities, type FilterExpr, type Query } from "@bmesh/core";

/**
 * A part of a query that cannot be sent. Whoever turns a query into a request throws it instead of
 * leaving the part out, and the adapter answers with a `validation` error: a server that never hears of a
 * filter returns more rows than were asked for (INV-5).
 */
export class UnsupportedQueryError extends Error {
  /** The part, as it is in the query. */
  readonly node: unknown;

  constructor(message: string, node?: unknown) {
    super(message);
    this.name = "UnsupportedQueryError";
    this.node = node;
  }
}

/** Throws for a value that JSON leaves out or turns into `null`. */
const checkJsonValue = (value: unknown, node: unknown): void => {
  if (Array.isArray(value)) {
    for (const item of value) checkJsonValue(item, node);
  } else if (
    ["undefined", "bigint", "function", "symbol"].includes(typeof value) ||
    (typeof value === "number" && !Number.isFinite(value)) ||
    (value instanceof Date && Number.isNaN(value.getTime()))
  ) {
    throw new UnsupportedQueryError(`The filter value ${String(value)} cannot be sent.`, node);
  }
};

/** Throws an {@link UnsupportedQueryError} when JSON would change or lose a value of the filter. */
export const assertJsonFilter = <TRow>(filter: FilterExpr<TRow>): void => {
  if (filter.kind === "and" || filter.kind === "or") {
    for (const child of filter.children) assertJsonFilter(child);
  } else if (filter.kind === "not") {
    assertJsonFilter(filter.child);
  } else if (filter.kind === "predicate") {
    const { op, value } = filter.predicate;
    if (op !== Operator.IsNull && op !== Operator.IsNotNull) checkJsonValue(value, filter);
  }
};

/**
 * Throws an {@link UnsupportedQueryError} for a part of the query that `capabilities` say is not there: a
 * second sort, `nulls: "first"`, sums by a dimension, a search, computed columns. The grid asks for most of
 * them only when they are declared; an app can ask for any.
 */
export const assertDeclaredParts = <TRow>(
  query: Query<TRow>,
  { sorting, aggregations, search, computedColumns }: AdapterCapabilities,
): void => {
  const { sort = [] } = query;
  const refuse = (part: string, capability: string, node: unknown): never => {
    throw new UnsupportedQueryError(
      `This adapter cannot send ${part}: \`capabilities.${capability}\` does not say so.`,
      node,
    );
  };
  if (sort.length > 1 && !sorting.multi) refuse("a second sort", "sorting.multi", sort);
  if (sorting.nulls === "db-default" && sort.some(({ nulls }) => nulls === "first")) {
    refuse("`nulls` of a sort", "sorting.nulls", sort);
  }
  const byDimension = query.aggregations?.find(({ by }) => by !== undefined && by.length > 0);
  if (byDimension && !aggregations.byDimension) {
    refuse("sums by a dimension", "aggregations.byDimension", byDimension);
  }
  if (query.search !== undefined && !search) refuse("a search", "search", query.search);
  if (query.computedColumns?.length && !computedColumns) {
    refuse("computed columns", "computedColumns", query.computedColumns);
  }
};

/** The `params` of a query; undefined for an empty object, which asks for nothing. */
export const paramsOf = <TRow>({ params }: Query<TRow>): Query<TRow>["params"] =>
  params && Object.keys(params).length > 0 ? params : undefined;
