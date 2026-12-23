import type { FinanceI18nOptions } from "./messages";
import { resolveFinanceMessage } from "./messages";
import { formatMoney } from "./money";

/**
 * Structural shape of a server `ApiVariance`, declared here so finance does
 * not depend on the adapter. `(variance, currencyCode)`:
 * - `(number, code)` formats with the currency's decimals;
 * - `(number, null)` formats with 2 decimals;
 * - `(null, null)` is a multi-currency group and renders "—", never `0.00`.
 */
export interface FinanceVariance {
  readonly accountTypeSideRelationId?: string;
  readonly variance: number | string | null;
  readonly currencyCode: string | null;
}

export interface VarianceListProps extends FinanceI18nOptions {
  readonly variances: readonly FinanceVariance[] | null | undefined;
  /** Optional labels keyed by `accountTypeSideRelationId` (never by index). */
  readonly labels?: Readonly<Record<string, string>>;
  /** Accessible name of the list. */
  readonly "aria-label"?: string;
}

/** Text of one variance: the formatted amount, or "—" when there is no value. */
export const formatVariance = (
  variance: FinanceVariance,
  options: FinanceI18nOptions = {},
): string =>
  variance.variance === null
    ? resolveFinanceMessage("finance.variance.none", options)
    : formatMoney(variance.variance, variance.currencyCode, {
        ...options,
        empty: resolveFinanceMessage("finance.variance.none", options),
      });

/** Renders server group variances as a list, one entry per side relation. Empty input renders nothing. */
export const VarianceList = ({
  variances,
  labels,
  "aria-label": ariaLabel,
  ...i18n
}: VarianceListProps) => {
  if (!variances || variances.length === 0) return null;
  return (
    <ul
      className="bmesh-cell-finance-variances"
      {...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel })}
    >
      {variances.map((variance, index) => {
        const id = variance.accountTypeSideRelationId;
        // An id of the server: only what the labels hold themselves.
        const label =
          id !== undefined && labels && Object.hasOwn(labels, id) ? labels[id] : undefined;
        return (
          <li
            key={id ?? `${variance.currencyCode ?? ""}:${index}`}
            className="bmesh-cell-finance-variance"
            data-bmesh-cell-finance-state={variance.variance === null ? "empty" : "value"}
            style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}
          >
            {label === undefined ? null : (
              <span className="bmesh-cell-finance-variance-label">{label} </span>
            )}
            {formatVariance(variance, i18n)}
          </li>
        );
      })}
    </ul>
  );
};
