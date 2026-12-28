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
  const before: (number | undefined)[] = [];
  values.forEach((value, i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[ends[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    before.push(ends[low - 1]);
    ends[low] = i;
  });
  const out = new Set(values.keys());
  for (let i = ends.at(-1); i !== undefined; i = before[i]) out.delete(i);
  return out;
};

/** Rows that changed their order times rows of the list: about a quarter of a second. */
const MAX_WORK = 1e8;

/**
 * The two versions by row id, in their order. `undefined` when that is more than {@link MAX_WORK}: then
 * the view has to be read again.
 */
export const structuralSteps = <TRow>(
  previous: ReadonlyMap<string, TRow>,
  next: ReadonlyMap<string, TRow>,
): Patch<TRow>[] | undefined => {
  const steps: Patch<TRow>[] = [];
  /** The rows that stay, with their places once the deleted ones are out. */
  const places = new Map<string, number>();
  // `forEach` of the maps: an array for each entry of 400,000 costs Firefox 40 ms a time.
  let at = 0;
  previous.forEach((row, rowId) => {
    if (next.has(rowId)) places.set(rowId, places.size);
    else steps.push({ kind: "row-delete", rowId, row, index: at });
    at += 1;
  });
  // From the end, so that no delete changes the index of the ones that follow.
  steps.reverse();

  // Each row that changed its order goes right behind the one it follows now, the first one first.
  // The list is one of numbers, the old places: a search in it is quick.
  const kept: string[] = [];
  const order: number[] = [];
  const inserts: Patch<TRow>[] = [];
  let index = 0;
  next.forEach((row, rowId) => {
    const place = places.get(rowId);
    if (place === undefined) {
      inserts.push({ kind: "row-insert", rowId, row, index });
    } else {
      order.push(place);
      kept.push(rowId);
    }
    index += 1;
  });
  const movers = outOfOrder(order);
  if (movers.size * order.length > MAX_WORK) return undefined;
  const list = [...places.values()];
  for (const i of movers) {
    const fromIndex = list.indexOf(order[i]!);
    list.splice(fromIndex, 1);
    const toIndex = i && list.indexOf(order[i - 1]!) + 1;
    list.splice(toIndex, 0, order[i]!);
    if (fromIndex !== toIndex) {
      steps.push({ kind: "row-move", rowId: kept[i]!, fromIndex, toIndex });
    }
  }

  return [...steps, ...inserts];
};
