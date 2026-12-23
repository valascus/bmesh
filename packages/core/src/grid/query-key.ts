import { type AdapterResult, err, gridError, ok } from "../adapter/errors";
import type { FalseFilterExpr, FilterExpr, IdInFilterExpr, Predicate } from "../adapter/query";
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
  if (kind === "function" || kind === "symbol" || kind === "bigint") {
    return err(gridError("validation", `${kind}s are not serializable`));
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? err(gridError("validation", "an invalid Date is not serializable"))
      : ok(undefined);
  }
  if (Array.isArray(value) || isPlainObject(value)) {
    for (const item of Array.isArray(value) ? value : Object.values(value)) {
      const result = validateSerializableValue(item);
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

  const isSet = op === Operator.In || op === Operator.NotIn;
  if ((isSet || op === Operator.Between) && !Array.isArray(value)) {
    return err(gridError("validation", `${op} predicate requires an array value`));
  }
  if (value === undefined) {
    return err(gridError("validation", `${op} predicate requires a value`));
  }
  const valid = validateSerializableValue(value);
  if (!valid.ok) {
    return valid;
  }
  if (isSet) {
    // Set semantics: the first of equal values, in canonical order.
    const byRepr = new Map<string, unknown>();
    for (const item of value as readonly unknown[]) {
      const repr = canonicalRepr(item);
      if (!byRepr.has(repr)) byRepr.set(repr, item);
    }
    const deduped = [...byRepr.keys()].sort().map((repr) => byRepr.get(repr));
    return ok({ field, op, value: deduped } as NormalizedPredicate<TRow>);
  }
  return ok({ field, op, value });
};

export const normalizeFilter = <TRow>(
  filter: FilterExpr<TRow>,
): AdapterResult<NormalizedFilter<TRow>> => {
  if (filter.kind === "predicate") {
    const normalized = normalizePredicate(filter.predicate);
    if (!normalized.ok) {
      return normalized;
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
      return child;
    }
    return ok({ kind: "not", child: child.value });
  }

  // A kind of a later version is refused: without it the query has other rows.
  if (filter.kind !== "and" && filter.kind !== "or") {
    return err(gridError("validation", "Unknown kind of filter."));
  }
  if (filter.children.length === 0) {
    return err(gridError("validation", "and/or must have children"));
  }
  const normalizedChildren: NormalizedFilter<TRow>[] = [];
  for (const child of filter.children) {
    const result = normalizeFilter(child);
    if (!result.ok) {
      return result;
    }
    normalizedChildren.push(result.value);
  }
  // Flatten direct same-kind children (one pass after recursion).
  const flattened = normalizedChildren.flatMap((child) =>
    child.kind === filter.kind ? child.children : [child],
  );
  if (flattened.length === 0) {
    return err(gridError("validation", "and/or must have children"));
  }
  return ok({ kind: filter.kind, children: flattened });
};
