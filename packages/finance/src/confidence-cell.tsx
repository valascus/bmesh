import type { CSSProperties } from "react";
import { resolveConfidence } from "./finance-values";

export interface ConfidenceCellProps {
  value: unknown;
}

export const ConfidenceCell = ({ value }: ConfidenceCellProps) => {
  const resolved = resolveConfidence(value);
  const style = { "--hbfs-grid-confidence-value": resolved.value } as CSSProperties;
  return (
    <span
      className="hbfs-grid-cell-finance hbfs-grid-cell-finance-confidence"
      role="img"
      aria-label={resolved.ariaLabel}
      data-hbfs-grid-cell-finance-state={resolved.kind}
      style={style}
    >
      <span className="hbfs-grid-cell-finance-confidence-track" aria-hidden="true">
        <span className="hbfs-grid-cell-finance-confidence-fill" />
      </span>
      <span className="hbfs-grid-cell-finance-confidence-text">{resolved.text}</span>
    </span>
  );
};
