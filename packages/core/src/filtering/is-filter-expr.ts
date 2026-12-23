import type { FilterExpr } from "../adapter/query";
import { allOperators, type Operator } from "./operators";

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";

/** A single operand that a saved filter can have. */
export const isFilterValue = (v: unknown): v is string | number | boolean =>
  v instanceof Date
    ? !Number.isNaN(+v)
    : typeof v === "number"
      ? Number.isFinite(v)
      : ["string", "boolean", "bigint"].includes(typeof v);

/** Deeper filters are not a filter that somebody made, and would end the recursion with a throw. */
const MAX_FILTER_DEPTH = 64;

/** Whether `expr` has the form of a filter. Never throws. */
export const isFilterExpr = (expr: unknown, depth = 0): expr is FilterExpr<unknown> => {
  if (!isRecord(expr) || depth > MAX_FILTER_DEPTH) return false;
  const { kind, children, child, ids, predicate } = expr;
  if (kind === "false") return true;
  if (kind === "id-in") return Array.isArray(ids) && ids.every((id) => typeof id === "string");
  if (kind === "not") return isFilterExpr(child, depth + 1);
  if (kind === "and" || kind === "or") {
    return Array.isArray(children) && children.every((part) => isFilterExpr(part, depth + 1));
  }
  if (kind !== "predicate" || !isRecord(predicate)) return false;
  const { field, op, value } = predicate;
  return (
    typeof field === "string" &&
    allOperators.includes(op as Operator) &&
    [value].flat().every((v) => v == null || isFilterValue(v))
  );
};
