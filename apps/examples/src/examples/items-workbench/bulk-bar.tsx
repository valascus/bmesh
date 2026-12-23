import { useId } from "react";
import type { PageSelection } from "./selection-summary";

const number = (value: number): string => value.toLocaleString("en-GB");

/** Why an act cannot run on what is selected; `undefined` when it can. */
export const refusalOf = (
  kind: "match" | "unmatch",
  { count, statuses }: PageSelection,
): string | undefined => {
  const of = (...wanted: string[]): number =>
    [...statuses].reduce((sum, [status, n]) => sum + (wanted.includes(status) ? n : 0), 0);
  if (kind === "unmatch") {
    return of("matched") === count ? undefined : "Only matched items can be unmatched";
  }
  if (count < 2) return "Select at least two items to match";
  return of("outstanding", "case") === count
    ? undefined
    : "Only outstanding items can be matched";
};

/** An act. It keeps the focus when it cannot run, and says why. */
const ActButton = ({
  kind,
  reason,
  isBusy,
  isWaiting,
  onAct,
}: {
  kind: "match" | "unmatch";
  /** Why it cannot run. */
  reason: string | undefined;
  isBusy: boolean;
  isWaiting: boolean;
  onAct: (kind: "match" | "unmatch") => void;
}) => {
  const id = useId();
  const isOff = reason !== undefined || isWaiting || isBusy;
  return (
    <>
      <button
        type="button"
        aria-disabled={isOff || undefined}
        aria-describedby={reason === undefined ? undefined : id}
        aria-busy={isBusy || undefined}
        title={reason}
        onClick={() => {
          if (!isOff) onAct(kind);
        }}
      >
        {kind === "match" ? "Match" : "Unmatch"}
      </button>
      {reason === undefined ? null : (
        <span id={id} className="iw-hidden">
          {reason}
        </span>
      )}
    </>
  );
};

/** What is selected in all the lists on screen, and what can be done with it. */
export const BulkBar = ({
  selection,
  pending,
  onAct,
  onClear,
}: {
  selection: PageSelection;
  pending: "match" | "unmatch" | undefined;
  onAct: (kind: "match" | "unmatch") => void;
  onClear: () => void;
}) => {
  const { count, isExact, hidden, sides, variance, stale, failed } = selection;
  if (count === 0) return null;
  return (
    <div role="region" aria-label="Selected items" className="iw-bulk">
      <button type="button" onClick={onClear}>
        Deselect all
      </button>
      <span aria-busy={stale || undefined} data-stale={stale || undefined}>
        <strong data-testid="variance">
          {sides.length === 2 ? `[${sides.join("<>")}] ` : ""}Variance: {variance || "–"}
        </strong>{" "}
        <span data-testid="selected-count">
          {isExact ? "" : "About "}
          {number(count)} {count === 1 ? "item" : "items"} selected
          {hidden ? `, ${number(hidden)} not in the current filter` : ""}
        </span>
        {failed ? " (could not be read)" : ""}
      </span>
      {(["match", "unmatch"] as const).map((kind) => (
        <ActButton
          key={kind}
          kind={kind}
          reason={refusalOf(kind, selection)}
          isBusy={pending === kind}
          isWaiting={stale || pending !== undefined}
          onAct={onAct}
        />
      ))}
    </div>
  );
};
