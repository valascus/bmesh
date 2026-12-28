import type { GroupClause } from "../adapter/query";
import { compareGroupKeys } from "../group-tree/group-tree";
import type { Breath } from "./breath";

/** Sorts with breaks: runs of rows that are in order are merged, two at a time. */
export const mergeSorted = async <T>(
  lists: readonly (readonly T[])[],
  compare: (a: T, b: T) => number,
  breath: Breath,
): Promise<readonly T[]> => {
  let runs = lists.filter((list) => list.length > 0);
  while (runs.length > 1) {
    const merged: (readonly T[])[] = [];
    for (let i = 0; i < runs.length; i += 2) {
      const [a, b] = [runs[i]!, runs[i + 1] ?? []];
      const out: T[] = [];
      for (let x = 0, y = 0; x < a.length || y < b.length;) {
        const takesA = y >= b.length || (x < a.length && compare(a[x]!, b[y]!) <= 0);
        out.push(takesA ? a[x++]! : b[y++]!);
        if (breath.due()) await breath.take();
      }
      merged.push(out);
    }
    runs = merged;
  }
  return runs[0] ?? [];
};

type GroupPath = readonly { readonly field: string; readonly value: unknown }[];

/**
 * Rows in the order of their groups, each group in the order that the rows have. `placeOf` says where the
 * grid lists a group: a server has an order of its own. When it does not list all of them, they come as
 * `compareGroupKeys` says of the value that each shows.
 */
export const inGroupOrder = async <TRow>(
  rows: readonly TRow[],
  groupBy: readonly GroupClause<TRow>[],
  keyOf: (row: TRow, field: string) => unknown,
  labelOf: (row: TRow, field: string, key: unknown) => unknown,
  placeOf: (path: GroupPath) => number | undefined,
  breath: Breath,
  parents: GroupPath = [],
): Promise<readonly TRow[]> => {
  const [clause, ...rest] = groupBy;
  if (!clause || rows.length === 0) return rows;
  const groups = new Map<
    unknown,
    { readonly key: unknown; readonly label: unknown; readonly rows: TRow[] }
  >();
  for (const row of rows) {
    const key = keyOf(row, clause.field);
    const id = key instanceof Date ? +key : key;
    const group = groups.get(id);
    if (group) group.rows.push(row);
    else groups.set(id, { key, label: labelOf(row, clause.field, key), rows: [row] });
    if (breath.due()) await breath.take();
  }
  const list = [...groups.values()].map((group) => {
    const path = [...parents, { field: clause.field, value: group.key }];
    return { ...group, path, place: placeOf(path) };
  });
  const isListed = list.every(({ place }) => place !== undefined);
  list.sort((a, b) =>
    isListed ? a.place! - b.place! : compareGroupKeys(a.label, b.label, clause.direction),
  );
  const out: TRow[] = [];
  for (const { rows: inside, path } of list) {
    for (const row of await inGroupOrder(inside, rest, keyOf, labelOf, placeOf, breath, path))
      out.push(row);
    if (breath.due()) await breath.take();
  }
  return out;
};
