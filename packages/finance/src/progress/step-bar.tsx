import { barToneClassName } from "./bar-parts";

/** Above this many steps no bar is drawn (E-157): the caption carries the figure. */
export const MAX_STEP_BAR_SEGMENTS = 16;

export interface StepBarProps {
  /** Number of steps (one segment each). */
  readonly count: number;
  /** Steps done: segments `0 .. done-1` are strong. */
  readonly done: number;
  /** Index of the current step (soft), or `null` when none (returned, not started, complete). */
  readonly current: number | null;
}

/**
 * One segment per step: done strong, current soft, the rest empty. Segments are `flex: 1 1 0` with
 * a 4 px minimum so a narrow column degrades gracefully; with more than 16 steps nothing is drawn.
 * Decorative: `aria-hidden`; the sign-off caption is the accessible name.
 */
export const StepBar = ({ count, done, current }: StepBarProps) => {
  const steps = Math.floor(count);
  if (!Number.isFinite(steps) || steps <= 0 || steps > MAX_STEP_BAR_SEGMENTS) return null;
  return (
    <span
      className="bmesh-cell-finance-bar bmesh-cell-finance-step-bar"
      data-bmesh-finance-bar="steps"
      aria-hidden="true"
      style={{
        display: "flex",
        flex: "0 1 auto",
        gap: 2,
        inlineSize: steps * 14,
        maxInlineSize: "100%",
        blockSize: 4,
      }}
    >
      {Array.from({ length: steps }, (_, index) => {
        const state = index < done ? "done" : index === current ? "current" : "pending";
        const tone = state === "done" ? "strong" : state === "current" ? "soft" : "empty";
        return (
          <span
            key={index}
            className={`bmesh-cell-finance-bar-step ${barToneClassName(tone)}`}
            data-bmesh-finance-step={state}
            style={{ flex: "1 1 0", minInlineSize: 4 }}
          />
        );
      })}
    </span>
  );
};
