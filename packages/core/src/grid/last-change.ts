import type { LastChange, PatchChangeDirection } from "../live/patch";

const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

export const computeChangeDirection = (
  previousValue: unknown,
  value: unknown,
): PatchChangeDirection => {
  const by = isFiniteNumber(previousValue) && isFiniteNumber(value) ? value - previousValue : 0;
  return by > 0 ? "up" : by < 0 ? "down" : "neutral";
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
  if (Object.is(previousValue, patchValue)) return undefined;
  const direction = computeChangeDirection(previousValue, patchValue);
  return { previousValue, value: patchValue, direction };
};
