import type { CSSProperties } from "react";
import { resolveConfidence } from "./finance-values";

export interface ConfidenceCellProps {
  value: unknown;
}

export const ConfidenceCell = ({ value }: ConfidenceCellProps) => {
  const resolved = resolveConfidence(value);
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
