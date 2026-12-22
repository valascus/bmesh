/**
 * Inserts, deletes and moves that lead from one version of a view to the next, as the contract of
 * `Patch` wants them: successive steps, and no move for a row that only shifts.
 */
import type { Patch } from "./patch";

/**
 * Which of `values` are not part of a longest increasing run: the rows that changed their order, when
 * the values are their old places.
 */
export const outOfOrder = (values: readonly number[]): ReadonlySet<number> => {
  /** For each length, where the run of that length with the lowest end stops. */
  const ends: number[] = [];
  const before: number[] = [];
  values.forEach((value, i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[ends[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    before.push(ends[low - 1] ?? -1);
    ends[low] = i;
  });
  const out = new Set(values.keys());
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]!) out.delete(i);
  return out;
};

/** The most rows that may change their order at once; both ways of taking patches read again before. */
const MAX_MOVES = 5_000;

/** `undefined` when more rows than {@link MAX_MOVES} changed their order: reading again is cheaper. */
export const structuralSteps = <TRow>(
  previousIds: readonly string[],
  previousRow: (rowId: string) => TRow,
  nextRows: readonly TRow[],
  getRowId: (row: TRow) => string,
): Patch<TRow>[] | undefined => {
  const steps: Patch<TRow>[] = [];
  const nextIds = nextRows.map(getRowId);
  const next = new Set(nextIds);
  /** The rows that stay, with their places once the deleted ones are out. */
  const places = new Map<string, number>();
  for (const rowId of previousIds) if (next.has(rowId)) places.set(rowId, places.size);
  // From the end, so that no delete changes the index of the ones that follow.
  for (let index = previousIds.length - 1; index >= 0; index -= 1) {
    const rowId = previousIds[index]!;
    if (!next.has(rowId)) steps.push({ kind: "row-delete", rowId, row: previousRow(rowId), index });
  }

  // Each mover goes right behind the row it follows in the new order, the first one first. It sits in
  // a gap between rows that do not move: `from` and `to` are how many of those are in front of it.
  const kept = nextIds.filter((rowId) => places.has(rowId));
  const outside = [...outOfOrder(kept.map((rowId) => places.get(rowId)!))];
  if (outside.length > MAX_MOVES) return undefined;
  const oldPlaces = outside.map((i) => places.get(kept[i]!)!).sort((a, b) => a - b);
  const movers = outside.map((i, k) => {
    const rowId = kept[i]!;
    const old = places.get(rowId)!;
    return { rowId, old, from: old - oldPlaces.indexOf(old), to: i - k };
  });
  movers.forEach(({ rowId, old, from, to }, k) => {
    let fromIndex = from;
    let toIndex = to + k; // all movers before it are in front of it
    movers.forEach((other, j) => {
      if (j < k ? other.to <= from : j > k && other.old < old) fromIndex += 1;
      if (j > k && other.from < to) toIndex += 1;
    });
    if (fromIndex !== toIndex) steps.push({ kind: "row-move", rowId, fromIndex, toIndex });
  });

  nextRows.forEach((row, index) => {
    const rowId = nextIds[index]!;
    if (!places.has(rowId)) steps.push({ kind: "row-insert", rowId, row, index });
  });
  return steps;
};
