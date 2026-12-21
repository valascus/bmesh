import type { FormatMoneyOptions, MoneyAmount } from "./money";
import { formatMoney } from "./money";

export interface MoneyCellProps<TRow> extends FormatMoneyOptions {
  readonly row: TRow;
  /** The amount (a decimal string for exactness) or a getter reading it from the row. */
  readonly value: MoneyAmount | ((row: TRow) => MoneyAmount);
  /** The row's currency code (`"EUR"`), or a getter reading it from the row. */
  readonly currency: string | null | undefined | ((row: TRow) => string | null | undefined);
}

/**
 * A money cell whose currency comes from the row, never the column (R-PRO balance/unexplained).
 * Missing amounts render the empty glyph, and the text is never truncated.
 */
export const MoneyCell = <TRow,>({ row, value, currency, ...options }: MoneyCellProps<TRow>) => {
  const amount = typeof value === "function" ? value(row) : value;
  const code = typeof currency === "function" ? currency(row) : currency;
  const empty = amount == null || amount === "";
  return (
    <span
      className="bmesh-cell-finance-money"
      data-bmesh-cell-finance-state={empty ? "empty" : "value"}
      style={{ whiteSpace: "nowrap", flex: "none", fontVariantNumeric: "tabular-nums" }}
    >
      {formatMoney(amount, code, options)}
    </span>
  );
};
