import type { CSSProperties } from "react";
import type { FinanceI18nOptions } from "./progress/messages";
import { resolveConfidence } from "./finance-values";

export interface ConfidenceCellProps extends FinanceI18nOptions {
  value: unknown;
}

export const ConfidenceCell = ({ value, messages, locale }: ConfidenceCellProps) => {
  const resolved = resolveConfidence(value, {
    ...(messages === undefined ? {} : { messages }),
    ...(locale === undefined ? {} : { locale }),
  });
  const style = { "--bmesh-confidence-value": resolved.value } as CSSProperties;
  return (
    <span
      className="bmesh-cell-finance bmesh-cell-finance-confidence"
      role="img"
      aria-label={resolved.ariaLabel}
      data-bmesh-cell-finance-state={resolved.kind}
      style={style}
    >
      <span className="bmesh-cell-finance-confidence-track" aria-hidden="true">
        <span className="bmesh-cell-finance-confidence-fill" />
      </span>
      <span className="bmesh-cell-finance-confidence-text">{resolved.text}</span>
    </span>
  );
};
