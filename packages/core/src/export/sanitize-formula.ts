/**
 * Formula-injection guard for STRING/FORMATTED output only. Native numeric/date values
 * must never be passed here (a raw numeric -5 must not be quoted). Prefixes a single
 * quote before a leading =, +, -, or @ so spreadsheets do not evaluate the cell.
 */
export const sanitizeFormula = (value: string): string =>
  /^[=+\-@]/.test(value) ? `'${value}` : value;
