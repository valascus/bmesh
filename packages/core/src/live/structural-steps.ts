/**
 * Inserts, deletes and moves that lead from one version of a view to the next, as the contract of
 * `Patch` wants them: successive steps, and no move for a row that only shifts.
 */
import { Fenwick } from "../group-tree/fenwick";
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

export const structuralSteps = <TRow>(
  previousIds: readonly string[],
  previousRow: (rowId: string) => TRow,
  nextRows: readonly TRow[],
  getRowId: (row: TRow) => string,
): Patch<TRow>[] => {
  const steps: Patch<TRow>[] = [];
  const nextIds = nextRows.map(getRowId);
  const next = new Set(nextIds);
  // From the end, so that no delete changes the index of the ones that follow.
  for (let index = previousIds.length - 1; index >= 0; index -= 1) {
    const rowId = previousIds[index]!;
    if (!next.has(rowId)) steps.push({ kind: "row-delete", rowId, row: previousRow(rowId), index });
  }

  // The rows that stay, in their new order; `places` are their old ones.
  const oldPlace = new Map<string, number>();
  for (const rowId of previousIds) if (next.has(rowId)) oldPlace.set(rowId, oldPlace.size);
  const kept = nextIds.filter((rowId) => oldPlace.has(rowId));
  const places = kept.map((rowId) => oldPlace.get(rowId)!);
  const movers = outOfOrder(places);
  if (movers.size > 0) {
    // Each mover goes right behind the row it follows in the new order. Counted are the rows in front
    // of a place: those that are where they belong (by new place), and movers to come (by old place).
    const settled = new Fenwick(places.map((_, i) => (movers.has(i) ? 0 : 1)));
    const waiting = new Fenwick(places.map(() => 0));
    for (const i of movers) waiting.add(places[i]!, 1);
    /** For each old place, the new place of the next row behind it that does not move. */
    const nextStayer = Array.from({ length: places.length + 1 }, () => places.length);
    places.forEach((place, i) => {
      if (!movers.has(i)) nextStayer[place] = i;
    });
    for (let place = places.length - 1; place >= 0; place -= 1) {
      nextStayer[place] = Math.min(nextStayer[place]!, nextStayer[place + 1]!);
    }
    /** The old place of the last row before the current one that does not move. */
    let stayer = -1;
    places.forEach((place, i) => {
      if (!movers.has(i)) {
        stayer = place;
        return;
      }
      const fromIndex = settled.prefix(nextStayer[place]!) + waiting.prefix(place);
      waiting.add(place, -1);
      const toIndex = settled.prefix(i) + waiting.prefix(stayer + 1);
      settled.add(i, 1);
      if (fromIndex !== toIndex) {
        steps.push({ kind: "row-move", rowId: kept[i]!, fromIndex, toIndex });
      }
    });
  }

  nextRows.forEach((row, index) => {
    const rowId = nextIds[index]!;
    if (!oldPlace.has(rowId)) steps.push({ kind: "row-insert", rowId, row, index });
  });
  return steps;
};
