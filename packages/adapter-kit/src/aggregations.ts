import {
  err,
  gridError,
  ok,
  type AdapterResult,
  type AggregationResult,
  type AggregationValue,
} from "@hbfs-grid/core";

/**
 * The only field of an aggregation clause this helper reads. Declared structurally
 * so callers can pass their fully-typed `AggregationClause<TRow>[]` without the
 * `Field<unknown>` widening that an `AggregationClause<unknown>` parameter forces.
 */
export interface AggregationKeyClause {
  as: string;
}

const isAggregationValue = (value: unknown): value is AggregationValue =>
  value === null ||
  typeof value === "number" ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  value instanceof Date;

/**
 * Re-key a raw server aggregation record onto each clause's `as` name, validating
 * that every value is a legal {@link AggregationValue}. A missing key resolves to
 * `null` (the same convention as the in-memory aggregator). A value of the wrong
 * shape is an adapter contract violation.
 */
export const rekeyAggregations = (
  raw: Record<string, unknown>,
  clauses: readonly AggregationKeyClause[],
): AdapterResult<AggregationResult> => {
  const result: AggregationResult = {};
  for (const clause of clauses) {
    const value = Object.prototype.hasOwnProperty.call(raw, clause.as) ? raw[clause.as] : null;
    if (!isAggregationValue(value)) {
      return err(
        gridError("adapter", `Aggregation "${clause.as}" returned a non-scalar value.`, value),
      );
    }
    result[clause.as] = value;
  }
  return ok(result);
};
