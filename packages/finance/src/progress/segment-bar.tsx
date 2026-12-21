import { useEffect } from "react";
import { barToneClassName } from "./bar-parts";
import type { BarTone } from "./bar-parts";

export interface SegmentBarDiagnostic {
  readonly code: "finance-segment-bar-overflow";
  readonly message: string;
  readonly total: number;
  readonly sum: number;
}

export interface SegmentBarProps {
  readonly auto: number;
  readonly manual: number;
  readonly tagged: number;
  readonly total: number;
  /** 160 px wide (side panel) instead of 80 px. */
  readonly wide?: boolean;
  /**
   * Called (from an effect) when `auto + manual + tagged > total`. The parts are scaled to the bar
   * (flex-grow) and the caption still carries the raw figures.
   */
  readonly onDiagnostic?: (diagnostic: SegmentBarDiagnostic) => void;
}

const count = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

const PARTS = [
  { key: "auto", tone: "strong" },
  { key: "manual", tone: "soft" },
  { key: "tagged", tone: "muted" },
] as const satisfies readonly { key: "auto" | "manual" | "tagged"; tone: BarTone }[];

/**
 * 4 x 80 px stacked bar for the Items-in-period cell. Parts (auto, manual, tagged) are
 * `flex: <count> 1 0`, non-zero parts keep a 2 px minimum so a tiny share stays visible, and the
 * untagged remainder is the track. Decorative: `aria-hidden`; the caption is the accessible name.
 */
export const SegmentBar = ({
  auto,
  manual,
  tagged,
  total,
  wide,
  onDiagnostic,
}: SegmentBarProps) => {
  const sizes = { auto: count(auto), manual: count(manual), tagged: count(tagged) };
  const totalCount = count(total);
  const sum = sizes.auto + sizes.manual + sizes.tagged;
  const overflow = sum > totalCount;
  useEffect(() => {
    if (!overflow) return;
    onDiagnostic?.({
      code: "finance-segment-bar-overflow",
      message: `SegmentBar parts sum to ${sum}, more than total ${totalCount}; scaled to the bar.`,
      total: totalCount,
      sum,
    });
  }, [overflow, onDiagnostic, sum, totalCount]);
  if (totalCount === 0) return null;
  const remainder = totalCount - sum;
  return (
    <span
      className={`bmesh-cell-finance-bar bmesh-cell-finance-segment-bar${wide === true ? " bmesh-cell-finance-bar-wide" : ""}`}
      data-bmesh-finance-bar="segments"
      aria-hidden="true"
      style={{
        display: "flex",
        flex: "0 0 auto",
        inlineSize: wide === true ? 160 : 80,
        blockSize: 4,
        overflow: "hidden",
      }}
    >
      {PARTS.map(({ key, tone }) =>
        sizes[key] > 0 ? (
          <span
            key={key}
            className={`bmesh-cell-finance-bar-part ${barToneClassName(tone)}`}
            data-bmesh-finance-part={key}
            style={{ flexGrow: sizes[key], flexShrink: 1, flexBasis: 0, minInlineSize: 2 }}
          />
        ) : null,
      )}
      {remainder > 0 ? (
        <span
          className="bmesh-cell-finance-bar-part bmesh-cell-finance-bar-track"
          data-bmesh-finance-part="untagged"
          style={{ flexGrow: remainder, flexShrink: 1, flexBasis: 0 }}
        />
      ) : null}
    </span>
  );
};
