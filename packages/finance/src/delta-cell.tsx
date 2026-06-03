import { resolveDelta } from "./finance-values";
import type { FinanceTone } from "./tones";
import { toneClassName } from "./tones";

export interface DeltaCellProps {
  value: unknown;
  invert?: boolean;
  tone?: FinanceTone;
  /** Override the visible text (e.g. a currency-formatted string); the arrow + tone still derive from the numeric value. */
  text?: string;
}

const ARROW: Record<"up" | "down", string> = { up: "▲", down: "▼" };

export const DeltaCell = ({ value, invert, tone, text }: DeltaCellProps) => {
  // Fold `text` into resolveDelta as the display string so the visible badge text AND the
  // aria-label derive from the same value (a currency string never drifts from "Up 1200").
  // Empty/non-finite values ignore `text` and keep their "No value" label.
  const resolved = resolveDelta(value, {
    ...(invert === undefined ? {} : { invert }),
    ...(tone === undefined ? {} : { tone }),
    ...(text === undefined ? {} : { display: text }),
  });
  const state =
    resolved.direction === "none" && resolved.kind === "empty" ? "empty" : resolved.direction;
  return (
    <span
      className={`hbfs-grid-cell-finance hbfs-grid-cell-finance-delta ${toneClassName(resolved.tone)}`}
      data-hbfs-grid-cell-finance-state={state}
      aria-label={resolved.ariaLabel}
    >
      {resolved.direction === "up" || resolved.direction === "down" ? (
        <span className="hbfs-grid-cell-finance-arrow" aria-hidden="true">
          {ARROW[resolved.direction]}
        </span>
      ) : null}
      {resolved.text}
    </span>
  );
};
