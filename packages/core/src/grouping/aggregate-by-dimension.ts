import type { AggregationClause } from "../adapter/query";
import type { DecimalString, DimensionedAggregate } from "../aggregates/aggregates";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import {
  compareDimensions,
  DecimalAccumulator,
  formatDecimal,
  MAX_DECIMAL_SCALE,
  parseDecimal,
  rescaleMinor,
  type DecimalParts,
} from "../values/money";

const findColumn = <TRow>(
  columns: readonly ColumnDef<TRow>[],
  key: string,
): ColumnDef<TRow> | undefined =>
  columns.find((column) => column.id === key) ??
  columns.find((column) => isFieldBackedColumn(column) && column.field === key);

const accessor = <TRow>(columns: readonly ColumnDef<TRow>[], key: string) => {
  const column = findColumn(columns, key);
  return column
    ? (row: TRow): unknown => getColumnValue(column, row)
    : (row: TRow): unknown => (row as Record<string, unknown>)[key];
};

const dimensionOf = (value: unknown): string | null =>
  value == null || value === ""
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);

/** Plain decimal string of a finite JS number, or undefined (exponent forms are not exact text). */
const numberAsDecimal = (value: number): string | undefined => {
  if (!Number.isFinite(value)) return undefined;
  const text = String(value);
  return /e/i.test(text) ? undefined : text;
};

type Contribution = { kind: "number"; value: number } | { kind: "decimal"; value: DecimalParts };

const aggregateBucket = (
  fn: AggregationClause<unknown>["function"],
  values: readonly unknown[],
): DecimalString | number | null | undefined => {
  const present = values.filter((value) => value != null && value !== "");
  if (present.length === 0) return undefined;
  const decimal = present.some((value) => typeof value === "string");
  const contributions: Contribution[] = [];
  for (const value of present) {
    if (decimal) {
      const text = typeof value === "number" ? numberAsDecimal(value) : value;
      const parsed = parseDecimal(text);
      // A value that is not an exact decimal poisons the money aggregate: null, never a guess.
      if (!parsed.ok) return null;
      contributions.push({ kind: "decimal", value: parsed.value });
    } else if (typeof value === "number" && Number.isFinite(value)) {
      contributions.push({ kind: "number", value });
    }
  }
  if (contributions.length === 0) return undefined;

  if (!decimal) {
    const numbers = contributions.map((entry) => entry.value as number);
    switch (fn) {
      case "sum":
        return numbers.reduce((acc, value) => acc + value, 0);
      case "avg":
        return numbers.reduce((acc, value) => acc + value, 0) / numbers.length;
      case "min":
        return numbers.reduce((a, b) => Math.min(a, b));
      case "max":
        return numbers.reduce((a, b) => Math.max(a, b));
      default:
        return numbers.length;
    }
  }

  const parts = contributions.map((entry) => entry.value as DecimalParts);
  if (fn === "min" || fn === "max") {
    let best = parts[0] as DecimalParts;
    let bestKey = rescaleMinor(best.minor, best.scale, MAX_DECIMAL_SCALE);
    for (const candidate of parts) {
      const key = rescaleMinor(candidate.minor, candidate.scale, MAX_DECIMAL_SCALE);
      if (fn === "min" ? key < bestKey : key > bestKey) {
        best = candidate;
        bestKey = key;
      }
    }
    return formatDecimal(best.minor, best.scale);
  }
  const accumulator = new DecimalAccumulator();
  for (const entry of parts) accumulator.add(entry);
  if (fn === "sum") return accumulator.value();
  // avg: exact quotient rounded half away from zero at the sum's scale.
  const { minor, scale } = accumulator.parts;
  const count = BigInt(accumulator.count);
  let quotient = minor / count;
  const remainder = minor % count;
  if ((remainder < 0n ? -remainder : remainder) * 2n >= count) {
    quotient += minor < 0n ? -1n : 1n;
  }
  return formatDecimal(quotient, scale);
};

/**
 * One aggregation clause with `by`, evaluated per dimension combination (master plan §7.10, D-20).
 * Money values (decimal strings) aggregate exactly with BigInt (INV-10); all-number columns use
 * number arithmetic. Rows without a value do not contribute; a dimension with no contributing row
 * is omitted (except for `count`). Results are sorted by dimension, null last.
 */
export function aggregateByDimension<TRow>(
  rows: readonly TRow[],
  clause: AggregationClause<TRow>,
  columns: readonly ColumnDef<TRow>[],
): readonly DimensionedAggregate[] {
  const byKeys = typeof clause.by === "string" ? [clause.by] : [...(clause.by ?? [])];
  const multi = Array.isArray(clause.by);
  const dimensionAccessors = byKeys.map((key) => accessor(columns, key));
  const valueAccessor = clause.field !== undefined ? accessor(columns, clause.field) : undefined;

  const buckets = new Map<string, { dims: (string | null)[]; rows: TRow[] }>();
  for (const row of rows) {
    const dims = dimensionAccessors.map((read) => dimensionOf(read(row)));
    const key = JSON.stringify(dims);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { dims, rows: [] };
      buckets.set(key, bucket);
    }
    bucket.rows.push(row);
  }

  const result: DimensionedAggregate[] = [];
  for (const { dims, rows: bucketRows } of [...buckets.values()].sort((a, b) =>
    compareDimensions(a.dims, b.dims),
  )) {
    const base = { dimension: dims[0] ?? null, ...(multi ? { dimensions: dims } : {}) };
    if (clause.function === "count" || valueAccessor === undefined) {
      result.push({ ...base, value: bucketRows.length, count: bucketRows.length });
      continue;
    }
    const values = bucketRows.map(valueAccessor);
    const value = aggregateBucket(clause.function, values);
    if (value === undefined) continue;
    const count = values.filter((entry) => entry != null && entry !== "").length;
    result.push({ ...base, value, count });
  }
  return result;
}
