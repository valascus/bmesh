/**
 * What an adapter answers, and the rows that an app hands over, are checked before the grid uses
 * them: a row without an id of its own has a place that never loads.
 */
import { encodePathKey } from "../group-tree/path-key";
import type { GroupChildren, GroupRow } from "../grouping/group-rows";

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
 * list, unless the ids `mayRepeat`.
 */
export const listProblem = <TRow>(
  items: unknown,
  getRowId: (row: TRow) => string,
  [field, ...below]: readonly string[] = [],
  mayRepeat?: boolean,
): string | undefined => {
  const wrong = (got: unknown, more = ""): string =>
    `Expected a list of ${field === undefined ? "rows" : `groups of "${field}"`} with unique text ids, not "${got}"${more}.`;
  if (!Array.isArray(items)) return wrong(items);
  const ids = new Set<unknown>();
  try {
    for (const item of items as readonly (TRow & GroupRow<TRow>)[]) {
      let id: unknown;
      if (field === undefined) id = getRowId(item);
      else {
        if (item.field !== field) return wrong(item.field);
        const inline = inlineItems(item.children, below[0]);
        const problem = inline && listProblem(inline, getRowId, below);
        if (problem) return problem;
        id = item.path && encodePathKey([{ field, value: item.key }]);
      }
      if (!id || typeof id !== "string") return wrong(id);
      if (ids.size === ids.add(id).size && !mayRepeat) return wrong(id, " twice");
    }
  } catch (error) {
    // No row at all, or one that `getRowId` does not know.
    return wrong(error);
  }
  return undefined;
};
