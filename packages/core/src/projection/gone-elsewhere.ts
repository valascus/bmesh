/** Which of the rows that were drawn in a grouped list went elsewhere by themselves (INV-24). */
import type { RenderRow } from "../grid/render-row";

/** For each of these, how many can be in rising order up to it, itself counted in. */
const runs = (list: readonly number[]): number[] => {
  const lengths: number[] = [];
  for (const own of list) {
    lengths.push(1 + Math.max(0, ...lengths.map((length, i) => (list[i]! < own ? length : 0))));
  }
  return lengths;
};

/**
 * `drawn`: the rows as they were, one below the other. A row went by itself when it is in another group now, or when
 * it is not in the order that most rows of its group kept (of two such orders either will do); and with a group goes what is in it. Opening or closing
 * something changes no order, nor does a row that comes or leaves. So how far a row went says nothing.
 */
export const goneElsewhere = <TRow>(
  drawn: readonly RenderRow<TRow>[],
  indexOf: (rowId: string) => number | undefined,
  groupOf: (rowId: string) => string | undefined,
): ReadonlySet<string> => {
  const gone = new Set<string>();
  /** The rows of each group, and the groups of each. Above the first group row only the level is known. */
  const lists = new Map<string | number, (readonly [rowId: string, index: number])[]>();
  /** The last row of each level: the groups around the next one. */
  const around: string[] = [];
  for (const row of drawn) {
    if (row.kind !== "group" && row.kind !== "data") continue;
    const { rowId } = row;
    const level = row.kind === "group" ? row.group.level : row.level!;
    const parent = around[level - 1];
    around.length = level;
    around[level] = rowId;
    const index = indexOf(rowId);
    if (index === undefined) continue;
    if (parent && groupOf(rowId) !== parent) gone.add(rowId);
    else lists.set(parent ?? level, [...(lists.get(parent ?? level) ?? []), [rowId, index]]);
  }
  // A group is in a list that comes before its own.
  for (const [parent, list] of lists) {
    const above = runs(list.map(([, index]) => index));
    const below = runs(list.map(([, index]) => -index).reverse()).reverse();
    const lengths = above.map((length, i) => length + below[i]!);
    const longest = Math.max(...lengths);
    list.forEach(([rowId], i) => {
      if (gone.has(parent as string) || lengths[i]! < longest) gone.add(rowId);
    });
  }
  return gone;
};
