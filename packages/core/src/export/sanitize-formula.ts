/**
 * Formula-injection guard for text only (INV-21): a single quote before a leading =, +, -, @, TAB or
 * CR, so that a spreadsheet does not run the cell. Never pass it a number or an amount: `cellText`
 * decides by the type of the column.
 */
export const sanitizeFormula = (value: string): string =>
  /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
