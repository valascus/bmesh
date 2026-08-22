import { resolveStatus, type StatusValues } from "./finance-values";
import { toneClassName } from "./tones";

export interface StatusCellProps {
  value: unknown;
  values: StatusValues;
}

export const StatusCell = ({ value, values }: StatusCellProps) => {
  const resolved = resolveStatus(value, values);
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
