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
  const button = (kind: "match" | "unmatch", label: string) => {
    const reason = refusalOf(kind, selection);
    const id = `iw-${kind}-reason`;
    return (
      <>
        <button
          type="button"
          // It keeps the focus, and says why it does nothing.
          aria-disabled={reason !== undefined || stale || pending !== undefined || undefined}
          aria-describedby={reason === undefined ? undefined : id}
          aria-busy={pending === kind || undefined}
          title={reason}
          onClick={() => {
            if (reason === undefined && !stale && pending === undefined) onAct(kind);
          }}
        >
          {label}
        </button>
        {reason === undefined ? null : (
          <span id={id} className="iw-hidden">
            {reason}
          </span>
        )}
      </>
    );
  };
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
      {button("match", "Match")}
      {button("unmatch", "Unmatch")}
    </div>
  );
};
