import type { AggregationClause } from "../adapter/query";
import type { DecimalString, DimensionedAggregate } from "../aggregates/aggregates";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import {
  compareDimensions,
  DecimalAccumulator,
  formatDecimal,
  readAmount,
  rescaleMinor,
  type DecimalParts,
} from "../values/money";

/** Reads a column by its id or its field, or else the field itself. */
const accessor = <TRow>(columns: readonly ColumnDef<TRow>[], key: string) => {
  const column =
    columns.find(({ id }) => id === key) ??
    columns.find((own) => isFieldBackedColumn(own) && own.field === key);
  return (row: TRow): unknown =>
    column ? getColumnValue(column, row) : (row as Record<string, unknown>)[key];
};

const dimensionOf = (value: unknown): string | null =>
  value == null || value === ""
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);

/** There are amounts, but one of them cannot be read: no sum is right. */
const UNKNOWN = { value: null, unknown: true } as const;

/** What `a` is more than `b`, in the smaller unit of the two. */
const difference = (a: DecimalParts, b: DecimalParts): bigint => {
  const scale = Math.max(a.scale, b.scale);
  return rescaleMinor(a.minor, a.scale, scale) - rescaleMinor(b.minor, b.scale, scale);
};

/**
 * `sum`, `avg`, `min` or `max` of at least one amount, exact: numbers count by their shortest text. A
 * decimal string, or a number when all are numbers and the result is one too.
 */
const aggregateAmounts = (
  fn: AggregationClause<unknown>["function"],
  values: readonly unknown[],
): { readonly value: DecimalString | number } | typeof UNKNOWN => {
  const accumulator = new DecimalAccumulator();
  const isNumeric = values.every((value) => typeof value === "number");
  let best: DecimalParts | undefined;
  for (const value of values) {
    const own = readAmount(value);
    if (!own) return UNKNOWN;
    accumulator.add(own);
    if (!best || (fn === "min" ? difference(best, own) : difference(own, best)) > 0n) best = own;
  }
  let result = fn === "min" || fn === "max" ? best! : accumulator.parts;
  if (fn === "avg") {
    if (isNumeric) return { value: Number(accumulator.value()) / values.length };
    // Rounded half away from zero at the scale of the sum.
    const { minor, scale } = result;
    const count = BigInt(values.length);
    result = { minor: (minor * 2n + (minor < 0n ? -count : count)) / (count * 2n), scale };
  }
  const text = formatDecimal(result.minor, result.scale);
  const number = isNumeric ? readAmount(Number(text)) : undefined;
  return { value: number && !difference(number, result) ? Number(text) : text };
};

/**
 * One aggregation clause with `by`, evaluated per dimension combination (master plan §7.10, D-20).
 * Amounts add up exactly (`aggregateAmounts`, INV-10). Rows without a value do not contribute; a
 * dimension with no contributing row is omitted (except for `count`). An amount that cannot be read makes
 * its dimension `unknown`. Results are sorted by dimension, null last.
 */
export function aggregateByDimension<TRow>(
  rows: readonly TRow[],
  clause: AggregationClause<TRow>,
  columns: readonly ColumnDef<TRow>[],
): readonly DimensionedAggregate[] {
  const { by = [] } = clause;
  const multi = typeof by !== "string" && by.length > 0;
  const dimensionAccessors = (typeof by === "string" ? [by] : by).map((key) =>
    accessor(columns, key),
  );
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
    const values = bucketRows
      .map(valueAccessor)
      .filter((value) => value != null && String(value).trim() !== "");
    if (values.length > 0) {
      const own = aggregateAmounts(clause.function, values);
      result.push({ ...base, ...own, count: values.length });
    }
  }
  return result;
}
