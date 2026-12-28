/** Which of the rows that were drawn in a grouped list went elsewhere by themselves (INV-24). */
import type { RenderRow } from "../grid/render-row";

type Place = readonly [rowId: string, index: number];

/** Leaves out as few of these as it takes for the others to be in order. Of two such ways each row of both stays. */
const inOrder = (places: readonly Place[]): Place[] => {
  /** How long the longest row of places in order is that ends at each of them. */
  const runs = (list: readonly Place[], sign: 1 | -1): number[] => {
    const lengths: number[] = [];
    for (const [, index] of list) {
      const isBefore = (_: number, i: number): boolean => sign * (index - list[i]![1]) > 0;
      lengths.push(1 + Math.max(0, ...lengths.filter(isBefore)));
    }
    return lengths;
  };
  const above = runs(places, 1);
  const below = runs([...places].reverse(), -1).reverse();
  const lengths = above.map((length, i) => length + below[i]!);
  const longest = Math.max(...lengths);
  return places.filter((_, i) => lengths[i] === longest);
};

/**
 * `drawn`: the rows as they were, one below the other. A row went by itself when it is in another group now, or when
 * it is not in the order that most rows of its group kept; and with a group goes what is in it. Opening or closing
 * something changes no order, nor does a row that comes or leaves. So how far a row went says nothing.
 */
export const goneElsewhere = <TRow>(
  drawn: readonly RenderRow<TRow>[],
  indexOf: (rowId: string) => number | undefined,
  groupOf: (rowId: string) => string | undefined,
): ReadonlySet<string> => {
  const gone = new Set<string>();
  /** The rows of each group, and the groups of each. Above the first group row nobody says which it was. */
  const lists = new Map<string | number, Place[]>();
  const parents = new Map<string, string | undefined>();
  const around: string[] = [];
  for (const row of drawn) {
    if (row.kind !== "group" && row.kind !== "data") continue;
    const { rowId } = row;
    const level = row.kind === "group" ? row.group.level : (row.level ?? 0);
    const parent = around[level - 1];
    around.length = level;
    if (row.kind === "group") around[level] = rowId;
    const index = indexOf(rowId);
    if (index === undefined) continue;
    parents.set(rowId, parent);
    if (parent !== undefined && groupOf(rowId) !== parent) {
      gone.add(rowId);
      continue;
    }
    const list = lists.get(parent ?? level);
    if (list) list.push([rowId, index]);
    else lists.set(parent ?? level, [[rowId, index]]);
  }
  for (const list of lists.values()) {
    const stayed = new Set(inOrder(list));
    for (const place of list) if (!stayed.has(place)) gone.add(place[0]);
  }
  // A group is before what is in it.
  for (const [rowId, parent] of parents) if (gone.has(parent!)) gone.add(rowId);
  return gone;
};
