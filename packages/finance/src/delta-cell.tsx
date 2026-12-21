import type { FinanceI18nOptions } from "./progress/messages";
import { resolveDelta } from "./finance-values";
import type { FinanceTone } from "./tones";
import { toneClassName } from "./tones";

export interface DeltaCellProps extends FinanceI18nOptions {
  value: unknown;
  invert?: boolean;
  tone?: FinanceTone;
  /** Override the visible text (e.g. a currency-formatted string); the arrow + tone still derive from the numeric value. */
  text?: string;
}

const ARROW: Record<"up" | "down", string> = { up: "▲", down: "▼" };

export const DeltaCell = ({ value, invert, tone, text, messages, locale }: DeltaCellProps) => {
  // Fold `text` into resolveDelta as the display string so the visible badge text AND the
  // aria-label derive from the same value (a currency string never drifts from "Up 1200").
  // Empty/non-finite values ignore `text` and keep their "No value" label.
  const resolved = resolveDelta(value, {
    ...(invert === undefined ? {} : { invert }),
    ...(tone === undefined ? {} : { tone }),
    ...(text === undefined ? {} : { display: text }),
    ...(messages === undefined ? {} : { messages }),
    ...(locale === undefined ? {} : { locale }),
  });
  const state =
    resolved.direction === "none" && resolved.kind === "empty" ? "empty" : resolved.direction;
  return (
    <span
      className={`bmesh-cell-finance bmesh-cell-finance-delta ${toneClassName(resolved.tone)}`}
      data-bmesh-cell-finance-state={state}
      aria-label={resolved.ariaLabel}
    >
      {resolved.direction === "up" || resolved.direction === "down" ? (
        <span className="bmesh-cell-finance-arrow" aria-hidden="true">
          {ARROW[resolved.direction]}
        </span>
      ) : null}
      {resolved.text}
    </span>
  );
};
