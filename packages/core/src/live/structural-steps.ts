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
 * `undefined` when that is more than {@link MAX_WORK}, or an id is there twice: then the view has to be
 * read again.
 */
export const structuralSteps = <TRow>(
  previous: ReadonlyMap<string, TRow>,
  nextRows: readonly TRow[],
  getRowId: (row: TRow) => string,
): Patch<TRow>[] | undefined => {
  const steps: Patch<TRow>[] = [];
  const nextIds = nextRows.map(getRowId);
  const next = new Set(nextIds);
  if (next.size < nextIds.length) return undefined;
  /** The rows that stay, with their places once the deleted ones are out. */
  const places = new Map<string, number>();
  [...previous].forEach(([rowId, row], index) => {
    if (next.has(rowId)) places.set(rowId, places.size);
    else steps.push({ kind: "row-delete", rowId, row, index });
  });
  // From the end, so that no delete changes the index of the ones that follow.
  steps.reverse();

  // Each row that changed its order goes right behind the one it follows now, the first one first.
  // The list is one of numbers, the old places: a search in it is quick.
  const kept = nextIds.filter((rowId) => places.has(rowId));
  const order = kept.map((rowId) => places.get(rowId)!);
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

  nextRows.forEach((row, i) => {
    const rowId = nextIds[i]!;
    if (!places.has(rowId)) steps.push({ kind: "row-insert", rowId, row, index: i });
  });
  return steps;
};
