import type { ColumnType } from "../columns/column-def";
import { sanitizeFormula } from "./sanitize-formula";

/**
 * What the values of a column are in a file. `date`: a day, without a time or a zone. `datetime`: a moment,
 * for a `date` column whose format shows the time.
 */
export type OutputType = ColumnType | "datetime";

/**
 * An amount, in any format, that a sheet may read: `-1234.50`, `-CHF 1,001.01`, `-1e-7`. Not one: a formula, a
 * sum, a cell name. A `custom` column can have anything, so there only a plain decimal string is an amount.
 */
const isAmount = (text: string, type?: string): boolean =>
  type === "custom"
    ? /^-[\d.]+$/.test(text)
    : (type === "number" || type === "currency") &&
      !/[\t\r=@(|!*/]|[^e][+-]|\D[a-z]\d|^\D+$/i.test(text);

/**
 * The text of one value in a file (INV-21, D-29): a decimal string as it is, the day of a `Date` in a `date`
 * column as the user's clock has it, any other `Date` as ISO. Text is guarded against formulas; an amount
 * never is.
 */
export const cellText = (value: unknown, type?: OutputType): string => {
  if (value == null) return "";
  if (value instanceof Date) {
    if (type !== "date") return value.toISOString();
    return new Date(+value - value.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  }
  return typeof value !== "string" || isAmount(value, type)
    ? String(value)
    : sanitizeFormula(value);
};
