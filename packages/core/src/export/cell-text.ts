import { sanitizeFormula } from "./sanitize-formula";

/**
 * The text of one value in a file (INV-21, D-29): a decimal string as it is, a `Date` as ISO. `type` is
 * the type of its column: what a `number`, `currency` or `custom` column has is an amount, and is not
 * guarded against formulas unless it has more than digits and signs.
 */
export const cellText = (value: unknown, type = ""): string => {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  return typeof value !== "string" ||
    (/^(number|cu)/.test(type) && !/[a-df-z=@(|!]/i.test(value))
    ? String(value)
    : sanitizeFormula(value);
};
