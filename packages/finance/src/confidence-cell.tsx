import type { CSSProperties } from "react";
import { resolveConfidence } from "./finance-values";

export interface ConfidenceCellProps {
  value: unknown;
}

export const ConfidenceCell = ({ value }: ConfidenceCellProps) => {
  const resolved = resolveConfidence(value);
  const style = { "--bgrid-confidence-value": resolved.value } as CSSProperties;
  return (
    <span
      className="bgrid-cell-finance bgrid-cell-finance-confidence"
      role="img"
      aria-label={resolved.ariaLabel}
      data-bgrid-cell-finance-state={resolved.kind}
      style={style}
    >
      <span className="bgrid-cell-finance-confidence-track" aria-hidden="true">
        <span className="bgrid-cell-finance-confidence-fill" />
      </span>
      <span className="bgrid-cell-finance-confidence-text">{resolved.text}</span>
    </span>
  );
};
