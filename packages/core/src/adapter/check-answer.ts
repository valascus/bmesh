/**
 * What an adapter answers, and the rows that an app hands over, are checked before the grid uses
 * them: a row without an id of its own has a place that never loads.
 */
import { encodePathKey, ownKeyOf } from "../group-tree/path-key";
import type { GroupChildren, GroupRow } from "../grouping/group-rows";

/** What came instead, for a message. An object may have no text of its own: this never throws. */
export const textOf = (got: unknown): string =>
  got && typeof got === "object" && !(got instanceof Error) ? "object" : String(got);

/**
 * The children that came inline with a group, when the next level can use them: `next` is its field,
 * `undefined` for rows. Others are asked for instead.
 */
export const inlineItems = <TRow>(
  children: GroupChildren<TRow> | undefined,
  next: string | undefined,
): readonly unknown[] | false | undefined =>
  children?.kind === "groups"
    ? children.groups.every(({ field }) => field === next) && children.groups
    : next === undefined && children?.rows;

/**
 * What is wrong with a list, in words; `undefined`: nothing. Rows, or groups with what came inline:
 * `fields` are those of the group levels from this list on. One pass. No id may be there twice in one
 * list, unless the ids `mayRepeat`. `byId` gets the items by their ids, for who needs them after.
 */
export const listProblem = <TRow>(
  items: unknown,
  getRowId: (row: TRow) => string,
  [field, ...below]: readonly string[] = [],
  mayRepeat?: boolean,
  byId = new Map<unknown, TRow>(),
): string | undefined => {
  const wrong = (got: unknown, more = ""): string =>
    `Expected a list of ${field === undefined ? "rows" : `groups of "${field}"`} with unique text ids, not "${textOf(got)}"${more}.`;
  if (!Array.isArray(items)) return wrong(items);
  try {
    for (const item of items as readonly (TRow & GroupRow<TRow>)[]) {
      let id: unknown;
      if (field === undefined) id = getRowId(item);
      else {
        if (item.field !== field) return wrong(item.field);
        const inline = inlineItems(item.children, below[0]);
        const problem = inline && listProblem(inline, getRowId, below);
        if (problem) return problem;
        id = item.path && encodePathKey([{ field, value: ownKeyOf(item) }]);
      }
      if (!id || typeof id !== "string") {
        return wrong(id, typeof id === "number" ? ", a number: use String(id)" : "");
      }
      if (byId.size === byId.set(id, item).size && !mayRepeat) return wrong(id, " twice");
    }
  } catch (error) {
    // No row at all, or one that `getRowId` does not know.
    return wrong(error);
  }
  return undefined;
};
