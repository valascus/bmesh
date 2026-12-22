import { type AdapterResult, err, gridError, ok } from "../adapter/errors";
import type {
  AggregationClause,
  FalseFilterExpr,
  FilterExpr,
  IdInFilterExpr,
  GroupClause,
  Predicate,
  Query,
  Range,
  SortClause,
} from "../adapter/query";
import { Operator } from "../filtering/operators";

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const validateSerializableValue = (value: unknown): AdapterResult<void> => {
  if (value === null) {
    return ok(undefined);
  }
  if (value === undefined) {
    return err(gridError("validation", "undefined is not serializable"));
  }
  const kind = typeof value;
  if (kind === "number" || kind === "string" || kind === "boolean") {
    return ok(undefined);
  }
  if (kind === "function") {
    return err(gridError("validation", "functions are not serializable"));
  }
  if (kind === "symbol") {
    return err(gridError("validation", "symbols are not serializable"));
  }
  if (kind === "bigint") {
    return err(gridError("validation", "bigints are not serializable"));
  }
  if (value instanceof Date) {
    return ok(undefined);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const result = validateSerializableValue(item);
      if (!result.ok) {
        return result;
      }
    }
    return ok(undefined);
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      const result = validateSerializableValue(value[key]);
      if (!result.ok) {
        return result;
      }
    }
    return ok(undefined);
  }
  return err(gridError("validation", "value is not serializable"));
};

export const canonicalRepr = (value: unknown): string => {
  if (value === null) {
    return "null";
  }
  if (typeof value === "number") {
    if (Number.isNaN(value)) {
      return "N";
    }
    if (value === Infinity) {
      return "I";
    }
    if (value === -Infinity) {
      return "-I";
    }
    return String(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (value instanceof Date) {
    return `D:${value.toISOString()}`;
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalRepr).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalRepr(value[k])}`).join(",")}}`;
  }
  // Defensive fallback; validateSerializableValue should have rejected these already.
  return JSON.stringify(value);
};

type NormalizedPredicate<TRow> = Predicate<TRow> & { value?: unknown };

export type NormalizedFilter<TRow> =
  | { kind: "and"; children: readonly NormalizedFilter<TRow>[] }
  | { kind: "or"; children: readonly NormalizedFilter<TRow>[] }
  | { kind: "not"; child: NormalizedFilter<TRow> }
  | { kind: "predicate"; predicate: NormalizedPredicate<TRow> }
  | FalseFilterExpr
  | IdInFilterExpr;

const normalizePredicate = <TRow>(
  predicate: Predicate<TRow>,
): AdapterResult<NormalizedPredicate<TRow>> => {
  const { field, op, value } = predicate;

  if (op === Operator.IsNull || op === Operator.IsNotNull) {
    return ok({ field, op });
  }

  if (op === Operator.In || op === Operator.NotIn) {
    if (!Array.isArray(value)) {
      return err(gridError("validation", `${op} predicate requires an array value`));
    }
    for (const item of value) {
      const result = validateSerializableValue(item);
      if (!result.ok) {
        return err(result.error);
      }
    }
    const seen = new Set<string>();
    const deduped: unknown[] = [];
    for (const item of value) {
      const repr = canonicalRepr(item);
      if (!seen.has(repr)) {
        seen.add(repr);
        deduped.push(item);
      }
    }
    deduped.sort((a, b) => {
      const ra = canonicalRepr(a);
      const rb = canonicalRepr(b);
      return ra < rb ? -1 : ra > rb ? 1 : 0;
    });
    return ok({ field, op, value: deduped });
  }

  if (op === Operator.Between) {
    if (!Array.isArray(value)) {
      return err(gridError("validation", "between predicate requires an array value"));
    }
    for (const item of value) {
      const result = validateSerializableValue(item);
      if (!result.ok) {
        return err(result.error);
      }
    }
    return ok({ field, op, value: [...value] });
  }

  if (value === undefined) {
    return err(gridError("validation", `${op} predicate requires a value`));
  }
  const result = validateSerializableValue(value);
  if (!result.ok) {
    return err(result.error);
  }
  return ok({ field, op, value });
};

export const normalizeFilter = <TRow>(
  filter: FilterExpr<TRow>,
): AdapterResult<NormalizedFilter<TRow>> => {
  if (filter.kind === "predicate") {
    const normalized = normalizePredicate(filter.predicate);
    if (!normalized.ok) {
      return err(normalized.error);
    }
    return ok({ kind: "predicate", predicate: normalized.value });
  }

  if (filter.kind === "false") {
    return ok({ kind: "false" });
  }

  if (filter.kind === "id-in") {
    for (const id of filter.ids) {
      if (typeof id !== "string") {
        return err(gridError("validation", "id-in ids must be strings"));
      }
    }
    return ok({ kind: "id-in", ids: [...new Set(filter.ids)].sort() });
  }

  if (filter.kind === "not") {
    const child = normalizeFilter(filter.child);
    if (!child.ok) {
      return err(child.error);
    }
    return ok({ kind: "not", child: child.value });
  }

  // and / or
  if (filter.children.length === 0) {
    return err(gridError("validation", "and/or must have children"));
  }
  const normalizedChildren: NormalizedFilter<TRow>[] = [];
  for (const child of filter.children) {
    const result = normalizeFilter(child);
    if (!result.ok) {
      return err(result.error);
    }
    normalizedChildren.push(result.value);
  }
  // Flatten direct same-kind children (one pass after recursion).
  const flattened: NormalizedFilter<TRow>[] = [];
  for (const child of normalizedChildren) {
    if (child.kind === filter.kind) {
      flattened.push(...child.children);
    } else {
      flattened.push(child);
    }
  }
  if (flattened.length === 0) {
    return err(gridError("validation", "and/or must have children"));
  }
  return ok({ kind: filter.kind, children: flattened });
};

export const encodeFilter = <TRow>(filter: NormalizedFilter<TRow>): string => {
  if (filter.kind === "predicate") {
    const { field, op, value } = filter.predicate;
    const base = `p:${String(field)}:${op}`;
    if (op === Operator.IsNull || op === Operator.IsNotNull) {
      return base;
    }
    return `${base}:${canonicalRepr(value)}`;
  }
  if (filter.kind === "not") {
    return `not(${encodeFilter(filter.child)})`;
  }
  if (filter.kind === "false") {
    return "false";
  }
  if (filter.kind === "id-in") {
    return `id-in(${canonicalRepr(filter.ids)})`;
  }
  return `${filter.kind}(${filter.children.map(encodeFilter).join(",")})`;
};

const encodeSort = <TRow>(clauses: readonly SortClause<TRow>[]): string =>
  clauses.map((c) => `${String(c.field)}:${c.direction}`).join(",");

const encodeGroupBy = <TRow>(clauses: readonly GroupClause<TRow>[]): string =>
  clauses.map((c) => `${String(c.field)}:${c.direction ?? "asc"}`).join(",");

const encodeAggregations = <TRow>(clauses: readonly AggregationClause<TRow>[]): string => {
  const sorted = [...clauses].sort((a, b) => {
    if (a.function !== b.function) {
      return a.function < b.function ? -1 : 1;
    }
    const fa = a.field === undefined ? "" : String(a.field);
    const fb = b.field === undefined ? "" : String(b.field);
    if (fa !== fb) {
      return fa < fb ? -1 : 1;
    }
    if (a.as !== b.as) {
      return a.as < b.as ? -1 : 1;
    }
    return 0;
  });
  return sorted
    .map((c) => `${c.function}:${c.field === undefined ? "" : String(c.field)}:${c.as}`)
    .join(",");
};

export const canonicalizeRange = (range: Range): AdapterResult<string> => {
  if (range.kind === "offset") {
    return ok(`offset|${range.offset}|${range.limit}`);
  }
  return ok(`cursor|${range.cursor ?? ""}|${range.direction}|${range.limit}`);
};

export const canonicalizeViewQuery = <TRow>(
  query: Omit<Query<TRow>, "range"> & { range?: Range },
): AdapterResult<string> => {
  let filterRepr = "";
  if (query.filter !== undefined) {
    const normalized = normalizeFilter(query.filter);
    if (!normalized.ok) {
      return err(normalized.error);
    }
    filterRepr = encodeFilter(normalized.value);
  }

  const sortRepr = query.sort === undefined ? "" : encodeSort(query.sort);
  const groupByRepr = query.groupBy === undefined ? "" : encodeGroupBy(query.groupBy);
  const aggsRepr = query.aggregations === undefined ? "" : encodeAggregations(query.aggregations);

  return ok(`v1|${filterRepr}|${sortRepr}|${groupByRepr}|${aggsRepr}`);
};

export const canonicalizeQuery = <TRow>(query: Query<TRow>): AdapterResult<string> => {
  const viewKey = canonicalizeViewQuery(query);
  if (!viewKey.ok) {
    return err(viewKey.error);
  }
  const rangeKey = canonicalizeRange(query.range);
  if (!rangeKey.ok) {
    return err(rangeKey.error);
  }
  return ok(`${viewKey.value}/${rangeKey.value}`);
};
