import type { FinanceI18nOptions } from "./progress/messages";
import { resolveStatus, type StatusValues } from "./finance-values";
import { toneClassName } from "./tones";

export interface StatusCellProps extends FinanceI18nOptions {
  value: unknown;
  values: StatusValues;
}

export const StatusCell = ({ value, values, messages, locale }: StatusCellProps) => {
  const resolved = resolveStatus(value, values, {
    ...(messages === undefined ? {} : { messages }),
    ...(locale === undefined ? {} : { locale }),
  });
  return (
    <span
      className={`bmesh-cell-finance bmesh-cell-finance-status ${toneClassName(resolved.tone)}`}
      data-bmesh-cell-finance-state={resolved.kind}
      aria-label={resolved.ariaLabel}
    >
      {resolved.text}
    </span>
  );
};
