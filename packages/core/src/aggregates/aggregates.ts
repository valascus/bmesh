/**
 * Totals and per-dimension aggregate value types (master plan §7.10, D-20). Types only; the decimal
 * helpers (`parseDecimal`, `formatDecimal`, `currencyScale`, `sumByDimension`) land with P7.
 */

declare const decimalBrand: unique symbol;

/** Exact decimal string, e.g. "-1234.50"; never a JS float on the money path (master plan §7.10, INV-10). */
export type DecimalString = string & { readonly [decimalBrand]: true };

/** One aggregate value for one dimension combination (master plan §7.10, D-20). */
export interface DimensionedAggregate {
  /** First dimension value, e.g. "GBP"; null = rows without a value (master plan §7.10). */
  readonly dimension: string | null;
  /** All dimension values in `by` order when `by` is an array, e.g. ["bank", "GBP"] (master plan §7.10, OD-3). */
  readonly dimensions?: readonly (string | null)[];
  /** Aggregate value; money values are decimal strings (master plan §7.10, INV-10). */
  readonly value: DecimalString | number | null;
  /**
   * With `value: null`: there are amounts, but one of them could not be read, so the total is not known.
   * Without it null means that there was no amount.
   */
  readonly unknown?: boolean;
  /** Rows contributing to this dimension combination (master plan §7.10). */
  readonly count?: number;
}

/** A totals/aggregate value: scalar, or a list per dimension when `AggregationClause.by` is set (master plan §7.10). */
export type AggregateValue = number | DecimalString | null | readonly DimensionedAggregate[];
