/** Which of the rows that were drawn in a grouped list went elsewhere by themselves (INV-24). */
import type { RenderRow } from "../grid/render-row";

/** A row, its place in its group now, and how far it went; then how much it counts: the less, the further. */
type Place = readonly [rowId: string, place: number, by: number];

/** For each row, what those count that can be in rising order up to it, itself counted in. */
const runs = (list: readonly Place[]): number[] => {
  const sums: number[] = [];
  for (const [, place, weight] of list) {
    sums.push(weight + Math.max(0, ...sums.filter((_, i) => list[i]![1] < place)));
  }
  return sums;
};

/**
 * `drawn`: the rows as they were, one below the other. A row went by itself when it is in another group now, or when
 * it passed rows of its group and not they it; and with a group goes what is in it. A block that passes 60 rows goes
 * 60 places, and they go as many as the block has: so those that went less far stayed, however many of each are
 * drawn. Of two rows that changed places neither did more. Opening or closing something changes no order, nor does a
 * row that comes or leaves.
 *
 * `placeOf`: the place that a row has in its group now, from 1 on, as `posInSet`; none when it is not in the list.
 */
export const goneElsewhere = <TRow>(
  drawn: readonly RenderRow<TRow>[],
  placeOf: (rowId: string) => number | undefined,
  groupOf: (rowId: string) => string | undefined,
): ReadonlySet<string> => {
  const gone = new Set<string>();
  /** The rows of each group, and the groups of each. */
  const lists = new Map<string | undefined, Place[]>();
  /** The last row of each level: the groups around the next one. */
  const around: (string | undefined)[] = [];
  for (const row of drawn) {
    if (row.kind !== "group" && row.kind !== "data") continue;
    const { rowId } = row;
    const level = row.kind === "group" ? row.group.level : row.level!;
    // The header above the first rows is not drawn: it is the one that the first of them has now.
    const parent = (around[level - 1] ??= groupOf(rowId));
    around.length = level;
    around[level] = rowId;
    const place = placeOf(rowId);
    if (groupOf(rowId) !== parent) gone.add(rowId);
    else if (place) {
      const list = lists.get(parent) ?? [];
      lists.set(parent, list);
      list.push([rowId, place, place - row.posInSet!]);
    }
  }
  // A group is in a list that comes before its own.
  for (const [parent, own] of lists) {
    // What came or left above all of them moves each by as much, as it does the last one that passed no other.
    const [, , common] = own
      .filter(([, place], i) => own.every(([, other], j) => i === j || other < place === j < i))
      .at(-1) ?? ["", 0, 0];
    const list = own.map(([id, place, by]): Place => [
      id,
      place,
      (1 + Math.abs(by - common)) ** -2,
    ]);
    const below = runs(list.map(([id, place, by]): Place => [id, -place, by]).reverse()).reverse();
    const sums = runs(list).map((sum, i) => sum + below[i]! - list[i]![2]);
    const most = Math.max(...sums) * (1 - 1e-9);
    list.forEach(([rowId], i) => {
      if (gone.has(parent!) || sums[i]! < most) gone.add(rowId);
    });
  }
  return gone;
};
