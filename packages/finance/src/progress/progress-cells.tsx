import type { DueOptions, OverdueInput } from "./due";
import { resolveDue } from "./due";
import { SegmentBar } from "./segment-bar";
import type { SegmentBarProps } from "./segment-bar";
import { signOffCaption } from "./sign-off-caption";
import type { SignOffInput } from "./sign-off-caption";
import { StepBar } from "./step-bar";
import { matchCaption } from "./match-caption";
import type { MatchCaptionOptions, MatchCounts } from "./match-caption";

export interface MatchCellProps extends MatchCaptionOptions {
  readonly counts: MatchCounts;
  readonly onDiagnostic?: SegmentBarProps["onDiagnostic"];
  readonly wide?: boolean;
}

/** Items-in-period cell: `SegmentBar` plus the caption words, which are the accessible name. */
export const MatchCell = ({ counts, onDiagnostic, wide, ...options }: MatchCellProps) => {
  const result = matchCaption(counts, options);
  return (
    <span className="bmesh-cell-finance-progress" data-bmesh-cell-finance-state={result.kind}>
      {result.kind === "figure" ? (
        <SegmentBar
          auto={counts.auto}
          manual={counts.manual}
          tagged={counts.tagged}
          total={counts.total}
          {...(wide === undefined ? {} : { wide })}
          {...(onDiagnostic === undefined ? {} : { onDiagnostic })}
        />
      ) : null}
      <span className="bmesh-cell-finance-progress-text" title={result.caption}>
        {result.caption}
      </span>
    </span>
  );
};

export type SignOffCellProps = SignOffInput & DueOptions;

/** Sign-off cell: `StepBar` plus the caption, which is the accessible name. */
export const SignOffCell = ({
  signOff,
  due,
  overdue,
  today,
  clock,
  ...options
}: SignOffCellProps) => {
  const result = signOffCaption({ signOff, due, overdue, today, clock }, options);
  return (
    <span className="bmesh-cell-finance-progress" data-bmesh-cell-finance-state={result.kind}>
      {result.steps ? <StepBar {...result.steps} /> : null}
      <span className="bmesh-cell-finance-progress-text" title={result.caption}>
        {result.caption}
      </span>
    </span>
  );
};

export type DueCellProps = OverdueInput & DueOptions;

/**
 * Due cell: "dd/mm/yyyy", "Overdue · dd/mm/yyyy" in the warning tone (the word plus the colour),
 * or "–". Declare the column with `usesClock: true` so the grid draws it again when
 * the day changes.
 */
export const DueCell = ({ due, overdue, today, clock, ...options }: DueCellProps) => {
  const resolved = resolveDue({ due, overdue, today, clock }, options);
  return (
    <span
      className={`bmesh-cell-finance-due${resolved.overdue ? " bmesh-cell-finance-due-overdue" : ""}`}
      data-bmesh-cell-finance-state={resolved.kind}
      {...(resolved.tone === undefined ? {} : { "data-bmesh-cell-tone": resolved.tone })}
    >
      {resolved.text}
    </span>
  );
};
