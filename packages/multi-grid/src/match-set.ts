import type { GridMatch, MatchIndex, MatchSet, PartnerRef } from "./types";

export const createMatchSet = (matches: readonly GridMatch[]): MatchSet => ({ matches });

/**
 * Builds a `(gridName, rowId)` partner index. `gridOrder` is the two grid names in
 * `[left, right]` order — `leftIds` belong to `gridOrder[0]`, `rightIds` to `gridOrder[1]`.
 * Cardinality-agnostic: a row on either side maps to every partner row in the paired match.
 */
export const buildMatchIndex = (
  matchSet: MatchSet,
  gridOrder: readonly [string, string],
): MatchIndex => {
  const [leftName, rightName] = gridOrder;
  // key: `${gridName}\u0000${rowId}` -> ordered partner refs (NUL separator so a
  // gridName/rowId containing any printable char, incl. a space, cannot collide).
  const forward = new Map<string, PartnerRef[]>();

  const key = (gridName: string, rowId: string): string => `${gridName}\u0000${rowId}`;
  const push = (gridName: string, rowId: string, partner: PartnerRef): void => {
    const k = key(gridName, rowId);
    const existing = forward.get(k);
    if (existing) {
      if (!existing.some((p) => p.gridName === partner.gridName && p.rowId === partner.rowId)) {
        existing.push(partner);
      }
    } else {
      forward.set(k, [partner]);
    }
  };

  for (const match of matchSet.matches) {
    for (const leftId of match.leftIds) {
      for (const rightId of match.rightIds) {
        push(leftName, leftId, { gridName: rightName, rowId: rightId });
        push(rightName, rightId, { gridName: leftName, rowId: leftId });
      }
    }
  }

  return {
    partnersOf(gridName, rowId) {
      return forward.get(key(gridName, rowId)) ?? [];
    },
  };
};
