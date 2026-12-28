// The grid that the app has, by the name of the package: a copy of its own would be put in a file that the two
// entries share, and every import of core would load that.
import {
  canSelectGroups,
  createGrid,
  encodePathKey,
  scopedSelection,
  toggleGroupSelection,
} from "@bmesh/core";
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import type { FilterExpr, Query, Range } from "../adapter/query";
import type { Field } from "../columns/column-def";
import type { GroupRow } from "../grouping/group-rows";

/** Your own rows and group fields, and what you expect of them. */
export interface GroupContract<TRow> {
  /** A new adapter over the same rows. */
  readonly createAdapter: () => Adapter<TRow>;
  readonly getRowId: (row: TRow) => string;
  /** The fields to group by, top level first. */
  readonly groupBy: readonly Field<TRow>[];
  /** The ids of the rows in each group of the last level, in any order. */
  readonly expected: readonly (readonly string[])[];
}

const say = (ids: Iterable<string>): string => `[${[...ids].sort().join(", ")}]`;

/** More pages than a check reads: of an adapter whose pages do not end. */
const MAX_PAGES = 10_000;

/** Throws for a cursor that was there before: the walk would start again from it, without an end. */
export const assertNewCursor = (seen: Set<string>, cursor: string): void => {
  if (seen.has(cursor)) {
    throw new Error(`The cursor "${cursor}" came a second time: the pages would never end.`);
  }
  seen.add(cursor);
};

/** Every page of a list; `first`: the answer for the first one. */
export const readAll = async <TRow>(
  { capabilities }: Adapter<TRow>,
  read: (range: Range) => Promise<GetRowsResult<TRow>>,
): Promise<{
  readonly rows: readonly TRow[];
  readonly groups: readonly GroupRow<TRow>[];
  readonly first: GetRowsResponse<TRow>;
}> => {
  const rows: TRow[] = [];
  const groups: GroupRow<TRow>[] = [];
  const limit = Math.min(capabilities.maxPageSize ?? capabilities.pageSize ?? 1_000, 1_000);
  let cursor: string | undefined;
  let first: GetRowsResponse<TRow> | undefined;
  const cursors = new Set<string>();
  for (let offset = 0, pages = 1; ; pages += 1) {
    const answer = await read(
      capabilities.pagination === "cursor"
        ? { kind: "cursor", direction: "next", limit, ...(cursor !== undefined && { cursor }) }
        : { kind: "offset", offset, limit },
    );
    if (!answer.ok) throw new Error(answer.error.message);
    const page: GetRowsResponse<TRow> = answer.value;
    first ??= page;
    const { length } = page.kind === "flat" ? page.rows : page.groups;
    if (page.kind === "flat") rows.push(...page.rows);
    else groups.push(...page.groups);
    offset += length;
    cursor = page.nextCursor;
    const isLast = capabilities.pagination === "cursor" ? cursor === undefined : length < limit;
    if (isLast || length === 0) return { rows, groups, first };
    if (capabilities.pagination === "cursor") assertNewCursor(cursors, cursor!);
    // No timeout of a test runner ends a loop over answers that come at once.
    if (pages === MAX_PAGES) {
      throw new Error(`No end after ${MAX_PAGES} pages: does the adapter ignore the \`offset\`?`);
    }
  }
};

/** The values that a query compares with `eq`, each with its field. */
const equalitiesOf = <TRow>(filter: FilterExpr<TRow> | undefined): readonly string[] => {
  if (filter?.kind === "and" || filter?.kind === "or") return filter.children.flatMap(equalitiesOf);
  if (filter?.kind === "not") return equalitiesOf(filter.child);
  if (filter?.kind !== "predicate" || filter.predicate.op !== "eq") return [];
  return [encodePathKey([{ field: filter.predicate.field, value: filter.predicate.value }])];
};

/**
 * What is wrong with the groups of an adapter: a group means its rows (INV-22). For each group, at each
 * level, the rows that the adapter brings itself and the rows that its path finds as a filter are the ones
 * that you expect. Where no filter can say a group, a grid on the adapter sends none, refuses to tick it,
 * and opens it only when the adapter brings its rows. Empty when all is right.
 */
export const groupProblems = async <TRow>({
  createAdapter,
  getRowId,
  groupBy,
  expected,
}: GroupContract<TRow>): Promise<readonly string[]> => {
  const adapter = createAdapter();
  const problems: string[] = [];
  const clauses = groupBy.map((field) => ({ field }));
  /** Only tells which groups a filter can say; it does not run. */
  const judge = createGrid<TRow>({
    adapter,
    getRowId,
    selection: scopedSelection(),
    enabled: false,
  });
  const unsayable: { readonly group: GroupRow<TRow>; readonly opens: boolean }[] = [];
  const found: string[] = [];

  /** The ids under a group; `path`: from the top, also when an answer is relative to its parent. */
  const visit = async (
    group: GroupRow<TRow>,
    path: GroupRow<TRow>["path"],
  ): Promise<ReadonlySet<string>> => {
    const name = path.map(({ field, key }) => `${field} = ${String(key)}`).join(", ");
    const isLeaf = path.length === groupBy.length;
    const asKeys = path.map(({ field, key }) => ({ field, value: key }));
    const canSay = canSelectGroups(judge, asKeys).ok;
    const own = adapter.getGroupChildren
      ? await readAll(adapter, (range) =>
          adapter.getGroupChildren!({
            query: { groupBy: clauses, range },
            path,
            range: range as Extract<Range, { kind: "offset" }>,
          }),
        )
      : group.children && {
          rows: group.children.kind === "rows" ? group.children.rows : [],
          groups: group.children.kind === "groups" ? group.children.groups : [],
        };
    if (path.length === 1 && !canSay) unsayable.push({ group, opens: own !== undefined });

    const children: FilterExpr<TRow>[] = path.map(({ field, key }) => ({
      kind: "predicate",
      predicate: { field, op: "eq", value: key },
    }));
    const query = canSay ? { filter: { kind: "and", children } as const } : undefined;
    const filtered =
      query &&
      new Set(
        (await readAll(adapter, (range) => adapter.getRows({ ...query, range }))).rows.map(
          getRowId,
        ),
      );

    let below = own;
    if (!below && query && !isLeaf) {
      const rest = { ...query, groupBy: clauses.slice(path.length) };
      below = await readAll(adapter, (range) => adapter.getRows({ ...rest, range }));
    }
    const ids = new Set(isLeaf ? (own?.rows.map(getRowId) ?? filtered) : []);
    for (const child of isLeaf ? [] : (below?.groups ?? [])) {
      const part = child.path.at(-1) ?? { field: child.field as Field<TRow>, key: child.key };
      for (const id of await visit(child, [...path, part])) ids.add(id);
    }
    if (filtered && say(filtered) !== say(ids)) {
      problems.push(`${name}: the filter finds ${say(filtered)}, the group has ${say(ids)}.`);
    }
    if (typeof group.rowCount === "number" && (own || filtered) && group.rowCount !== ids.size) {
      problems.push(`${name}: it says ${group.rowCount} rows and has ${say(ids)}.`);
    }
    if (isLeaf && (own || filtered)) found.push(say(ids));
    return ids;
  };

  const top = await readAll(adapter, (range) => adapter.getRows({ groupBy: clauses, range }));
  for (const group of top.groups) await visit(group, group.path);
  judge.destroy();
  const wanted = expected.map(say);
  // A group that nothing can open has no rows to compare.
  if (unsayable.every(({ opens }) => opens)) {
    for (const ids of wanted) if (!found.includes(ids)) problems.push(`No group has ${ids}.`);
  }
  for (const [i, ids] of found.entries()) {
    if (!wanted.includes(ids)) problems.push(`A group has ${ids}, which you do not expect.`);
    else if (found.indexOf(ids) !== i) problems.push(`Two groups have ${ids}.`);
  }
  if (unsayable.length === 0) return problems;

  // What the grid does with such a group.
  const sent = new Set<string>();
  const target = createAdapter();
  const recording = new Proxy(Object.create(target) as Adapter<TRow>, {
    get(_, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (first: Query<TRow>, ...rest: unknown[]): unknown => {
        if (key === "getRows") for (const eq of equalitiesOf(first.filter)) sent.add(eq);
        return value.call(target, first, ...rest) as unknown;
      };
    },
    has: (_, key) => Reflect.has(target, key),
  });
  const grid = createGrid<TRow>({ adapter: recording, getRowId, selection: scopedSelection() });
  const settled = async (isDone: () => boolean): Promise<void> => {
    for (let i = 0; i < 500 && !isDone(); i += 1) await new Promise((next) => setTimeout(next, 10));
  };
  const rowOf = (group: GroupRow<TRow>) => grid.getRenderRow(group.id);
  const set = grid.setGroupBy(clauses);
  if (!set.ok) problems.push(`The grid refuses to group: ${set.error.message}`);
  await settled(() => unsayable.some(({ group }) => rowOf(group)));
  for (const { group, opens } of unsayable) {
    // One outside of the first page is not on display.
    if (!rowOf(group)) continue;
    const before = grid.getSelection();
    if (toggleGroupSelection(grid, group.id).ok || grid.getSelection() !== before) {
      problems.push(`${group.id}: it can be ticked, and no filter can say it.`);
    }
    if (grid.toggleGroup(group.id).ok !== opens) {
      problems.push(`${group.id}: ${opens ? "it does not open" : "it opens without rows"}.`);
    }
    const isRead = (): boolean =>
      grid.getSnapshot().rows.every(({ kind }) => kind !== "placeholder");
    await settled(isRead);
    if (!isRead()) problems.push(`${group.id}: its rows do not come.`);
    if (opens) grid.toggleGroup(group.id);
    if (sent.has(encodePathKey(group.path.map(({ field, key }) => ({ field, value: key }))))) {
      problems.push(`${group.id}: an "eq" was sent that cannot say it.`);
    }
  }
  grid.destroy();
  return problems;
};

/**
 * Checks with your own rows that a group means its rows: `groupContract("orders", { createAdapter, … })` in
 * a test file. Take values that look alike to your server: `1.0` and `1.00`, `A` and `a`, null and "".
 */
export const groupContract = <TRow>(name: string, contract: GroupContract<TRow>): void => {
  describe(name, () => {
    it(`a group by ${contract.groupBy.join(", ")} means its rows (INV-22)`, async () => {
      expect(await groupProblems(contract)).toEqual([]);
    });
  });
};
