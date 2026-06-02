import type { LastChange, PatchChangeDirection } from "../live/patch";

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export const computeChangeDirection = (
  previousValue: unknown,
  value: unknown,
): PatchChangeDirection => {
  if (!isFiniteNumber(previousValue) || !isFiniteNumber(value)) return "neutral";
  if (value > previousValue) return "up";
  if (value < previousValue) return "down";
  return "neutral";
};

/**
 * Coalesced net-change rule (ADR-0003 / design §5 Phase 13b):
 * the net change of a burst is the *first* patch's previousValue vs the *last*
 * patch's value. When the net previous and next values are equal (Object.is),
 * the burst produced no visible change and no flash should be shown — returns
 * `undefined` so the caller clears the ledger entry.
 */
export const mergeLastChange = (
  existing: LastChange | undefined,
  patchPreviousValue: unknown,
  patchValue: unknown,
): LastChange | undefined => {
  // Branch on whether a prior ledger entry EXISTS, not on the truthiness/nullishness
  // of its previousValue: a coalesced base can legitimately be null/undefined and must
  // be preserved (design §5 Phase 13 edge a — earliest previousValue wins).
  const previousValue = existing !== undefined ? existing.previousValue : patchPreviousValue;
  const value = patchValue;
  if (Object.is(previousValue, value)) return undefined;
  return { previousValue, value, direction: computeChangeDirection(previousValue, value) };
};
