// From the package by its name, as in `group-contract.ts`.
import { getColumnValue } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ExportRequest } from "../adapter/export-request";
import type { FilterExpr, Query, Range, SortClause } from "../adapter/query";
import type { ColumnDef, Field } from "../columns/column-def";
import { Operator } from "../filtering/operators";
import { Sel, type Selection } from "../selection/sel";
import { assertNewCursor, groupProblems, readAll } from "./group-contract";

export interface ContractRow {
  id: string;
  status: "matched" | "break";
  amount: number;
}

export const contractRows: ContractRow[] = [
  { id: "1", status: "break", amount: 30 },
  { id: "2", status: "matched", amount: 10 },
  { id: "3", status: "break", amount: 20 },
];

export const contractColumns: ColumnDef<ContractRow>[] = [
  { id: "status", field: "status", type: "enum", values: ["matched", "break"] },
  { id: "amount", field: "amount", type: "number" },
];

/**
 * Your own rows and columns, and the ids that you expect of them. Take at least three rows. A check for
 * which you give nothing is reported as skipped.
 */
export interface ContractData<TRow> {
  /** What the adapter holds, in the order in which it gives them without a sort. */
  readonly rows: readonly TRow[];
  /** Columns that the adapter has. */
  readonly columns: readonly ColumnDef<TRow>[];
  readonly getRowId: (row: TRow) => string;
  /**
   * A condition that some rows meet and some do not, and the ids of those that do, in the order of
   * `sort`. `exported`: texts that a CSV file of them has; `notExported`: texts of the other rows,
   * which it must not have.
   */
  readonly filter: {
    readonly where: FilterExpr<TRow>;
    readonly ids: readonly string[];
    readonly exported?: readonly string[];
    readonly notExported?: readonly string[];
  };
  /** A sort that leaves no two rows equal, and the ids of all rows in it. */
  readonly sort: { readonly by: SortClause<TRow>; readonly ids: readonly string[] };
  /** The same with several keys. */
  readonly multiSort?: {
    readonly by: readonly SortClause<TRow>[];
    readonly ids: readonly string[];
  };
  /** Groupings, and the ids in each group of the last level: see `groupContract`. */
  readonly groups?: readonly {
    readonly by: readonly Field<TRow>[];
    readonly ids: readonly (readonly string[])[];
  }[];
  /** A number field, summed by the first field of the first of `groups`. */
  readonly sum?: Field<TRow>;
  /** For `changeRow`: a change that no group and no sum of the query names. */
  readonly change?: { readonly id: string; readonly values: Partial<TRow> };
}

const contractData: ContractData<ContractRow> = {
  rows: contractRows,
  columns: contractColumns,
  getRowId: (row) => row.id,
  filter: {
    where: {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    },
    ids: ["3", "1"],
    exported: ["20", "30"],
    notExported: ["matched"],
  },
  sort: { by: { field: "amount", direction: "asc" }, ids: ["2", "3", "1"] },
  multiSort: {
    by: [
      { field: "status", direction: "asc" },
      { field: "amount", direction: "asc" },
    ],
    ids: ["3", "1", "2"],
  },
  groups: [
    { by: ["status"], ids: [["1", "3"], ["2"]] },
    { by: ["status", "amount"], ids: [["1"], ["2"], ["3"]] },
  ],
  sum: "amount",
  change: { id: "1", values: { amount: 99 } },
};

export interface AdapterContractOptions<TRow = ContractRow> {
  /** Without it the adapter holds `contractRows`, with `contractColumns`. */
  readonly data?: ContractData<TRow>;
  createCursorAdapter?: () => Adapter<TRow>;
  /**
   * Changes a row on the server, as another user does, and resolves once the adapter has told. Without it
   * the rules for live changes are not checked.
   */
  changeRow?: (adapter: Adapter<TRow>, id: string, change: Partial<TRow>) => void | Promise<void>;
}

/**
 * What an adapter with live changes left out. A grid that shows groups reads them again only for a field
 * that its query names (ADR-0003), so the adapter says it when a group row changed for another reason: with
 * a `group-update`, or `onInvalidate`. Undefined when it did, or when no group row changed. `field`: the one
 * that the groups are of; the change does not touch it.
 */
export const untoldGroupChange = async <TRow = ContractRow>(
  adapter: Adapter<TRow>,
  change: () => void | Promise<void>,
  field = "status" as Field<TRow>,
): Promise<string | undefined> => {
  // No sum is asked for: nothing here names another field.
  const query: Query<TRow> = {
    range: rangeOf(adapter, 10),
    groupBy: [{ field }],
  };
  const groups = async (): Promise<string> => {
    const result = await adapter.getRows(query);
    if (!result.ok || result.value.kind !== "grouped") return "no groups";
    return JSON.stringify(result.value.groups.map(({ children: _rows, ...group }) => group));
  };
  const before = await groups();
  let isTold = false;
  const stop = adapter.subscribe?.({
    onPatches: (patches) => void (isTold ||= patches.some(({ kind }) => kind === "group-update")),
    onInvalidate: () => void (isTold = true),
  });
  await change();
  stop?.();
  const after = await groups();
  return before === after || isTold ? undefined : `${before} became ${after}, and nobody said so`;
};

/** The first `limit` rows, in the pagination of the adapter. */
const rangeOf = <TRow>({ capabilities }: Adapter<TRow>, limit: number): Range =>
  capabilities.pagination === "cursor"
    ? { kind: "cursor", direction: "next", limit }
    : { kind: "offset", offset: 0, limit };

const operatorsOf = <TRow>(filter: FilterExpr<TRow>): readonly Operator[] => {
  if (filter.kind === "and" || filter.kind === "or") return filter.children.flatMap(operatorsOf);
  if (filter.kind === "not") return operatorsOf(filter.child);
  return filter.kind === "predicate" ? [filter.predicate.op] : [];
};

/** Sums of numbers with fractions, compared. */
const rounded = (value: number): number => Math.round(value * 1e6) / 1e6;

/** Pairs in one order, whatever order they came in. */
const inOrder = (pairs: readonly (readonly [unknown, unknown])[]): readonly string[] =>
  pairs.map((pair) => JSON.stringify(pair)).sort();

const textOf = async (file: Blob | string | Uint8Array): Promise<string> => {
  if (typeof file === "string") return file;
  return file instanceof Uint8Array ? new TextDecoder().decode(file) : file.text();
};

/**
 * The checks of an adapter, as tests under `name`. Each adapter holds `contractRows`, or the rows of
 * `options.data`. A check that does not apply to what the adapter declares and has is skipped.
 */
export function adapterContract(
  name: string,
  createAdapter: () => Adapter<ContractRow>,
  options?: AdapterContractOptions,
): void;
export function adapterContract<TRow>(
  name: string,
  createAdapter: () => Adapter<TRow>,
  options: AdapterContractOptions<TRow> & { readonly data: ContractData<TRow> },
): void;
export function adapterContract<TRow>(
  name: string,
  createAdapter: () => Adapter<TRow>,
  options: AdapterContractOptions<TRow> = {},
): void {
  const isOwn = options.data !== undefined;
  const data = options.data ?? (contractData as unknown as ContractData<TRow>);
  const { rows, filter, sort, multiSort, groups = [], sum, getRowId } = data;
  const first = groups[0];
  const idsOf = (list: readonly TRow[]): string[] => list.map(getRowId);
  const rowOf = (id: string): TRow => rows.find((row) => getRowId(row) === id)!;
  const valueOf = (row: TRow, field: Field<TRow>): unknown => {
    const column = data.columns.find((one) => "field" in one && one.field === field);
    return column ? getColumnValue(column, row) : row[field];
  };
  const totalOf = (field: Field<TRow>, ids: readonly string[]): number =>
    rounded(ids.reduce((total, id) => total + Number(valueOf(rowOf(id), field)), 0));
  /** A filter that the adapter says it can do. */
  const filters = ({ capabilities: { filtering } }: Adapter<TRow>): boolean =>
    filtering.enabled && operatorsOf(filter.where).every((op) => filtering.operators.includes(op));
  /** One row that the filter finds, and one that it does not. */
  const inside = filter.ids.at(-1)!;
  const outside = sort.ids.find((id) => !filter.ids.includes(id))!;

  describe(name, () => {
    it("declares capabilities", () => {
      const adapter = createAdapter();
      expect(typeof adapter.capabilities.filtering.enabled).toBe("boolean");
      expect(["exact", "approximate", "none"]).toContain(adapter.capabilities.totalCount);
    });

    if (isOwn) {
      it("has your columns", () => {
        const { columns } = createAdapter();
        for (const column of data.columns) {
          const theirs = columns.find(({ id }) => id === column.id);
          expect(theirs, column.id).toMatchObject({
            type: column.type,
            ...("field" in column && { field: column.field }),
          });
        }
      });
    }

    it("filters, sorts, and paginates rows", async () => {
      const adapter = createAdapter();
      const { sorting, totalCount, pagination } = adapter.capabilities;
      const isFiltered = filters(adapter);
      // No filter is sent when filtering is unsupported: every row is in scope.
      const query = {
        ...(isFiltered && { filter: filter.where }),
        ...(sorting.enabled && { sort: [sort.by] }),
      };
      const ids = isFiltered ? filter.ids : sort.ids;
      const windowAt = async (range: Range) => {
        const result = await adapter.getRows({ range, ...query });
        if (!result.ok) throw new Error(result.error.message);
        expect(result.value.kind).toBe("flat");
        return result.value as Extract<typeof result.value, { kind: "flat" }>;
      };

      let start: string;
      if (!isFiltered) {
        const read = await readAll(adapter, (range) => adapter.getRows({ range, ...query }));
        if (sorting.enabled) expect(idsOf(read.rows)).toEqual(sort.ids);
        else expect(idsOf(read.rows).sort()).toEqual(idsOf(rows).sort());
        if (totalCount === "exact") expect(read.first.totalCount).toBe(rows.length);
        start = getRowId(read.rows[0]!);
      } else {
        const page = await windowAt(rangeOf(adapter, 1));
        // The filter narrows to the rows of `filter.ids`, and the window slices to one: the first of
        // them in the sort, or without sorting the first in source order.
        start = sorting.enabled ? ids[0]! : idsOf(rows).find((id) => ids.includes(id))!;
        expect(idsOf(page.rows)).toEqual([start]);
        // The rows of the suite itself come as they are.
        if (!isOwn) expect(page.rows).toEqual([rowOf(start)]);
        if (totalCount === "exact") expect(page.totalCount).toBe(ids.length);
      }

      if (pagination !== "offset") return;
      // The second row by its offset: an adapter that ignores it answers with the first one again.
      const second = idsOf((await windowAt({ kind: "offset", offset: 1, limit: 1 })).rows);
      if (sorting.enabled) {
        expect(second).toEqual(ids.slice(1, 2));
      } else {
        // The order is the adapter's own: one row of the list, and not the one before it.
        expect(second).toHaveLength(Math.min(1, ids.length - 1));
        expect(second).not.toContain(start);
        for (const id of second) expect(ids).toContain(id);
      }
    });

    it("refuses a filter of a kind that it does not know, also inside another one", async ({
      skip,
    }) => {
      const adapter = createAdapter();
      // The grid sends no filter at all to such an adapter.
      if (!adapter.capabilities.filtering.enabled) return skip("declares no filtering");
      // A grid of a later version may send it. Without it the answer has other rows than were asked for.
      const unknown = { kind: "of-a-later-version" } as unknown as FilterExpr<TRow>;
      for (const later of [
        unknown,
        { kind: "not", child: unknown },
        { kind: "and", children: [unknown] },
        { kind: "or", children: [unknown, { kind: "false" }] },
        // It is no `and`, whatever it has in it.
        { ...unknown, children: [{ kind: "false" }] },
      ] as FilterExpr<TRow>[]) {
        const result = await adapter
          .getRows({ range: rangeOf(adapter, 10), filter: later })
          .catch(() => ({ ok: false }));
        expect(result.ok, JSON.stringify(later)).toBe(false);
      }
    });

    it("says when a new value changes a group row that the query does not explain", async ({
      skip,
    }) => {
      const { changeRow } = options;
      const { change } = data;
      const adapter = createAdapter();
      if (!changeRow || !change || !first) return skip("no `changeRow`, `change` or `groups`");
      if (!adapter.subscribe || !adapter.capabilities.grouping.enabled) {
        return skip("no live changes, or no grouping");
      }
      expect(
        await untoldGroupChange(
          adapter,
          () => changeRow(adapter, change.id, change.values),
          first.by[0]!,
        ),
      ).toBeUndefined();
    });

    it("orders rows by multiple sort keys when multi-sort is declared", async ({ skip }) => {
      const adapter = createAdapter();
      const { enabled, multi } = adapter.capabilities.sorting;
      // Without it the order of a sort with several keys is not said.
      if (!enabled || !multi || !multiSort) return skip("no multi-sort, or no `multiSort`");
      const read = await readAll(adapter, (range) =>
        adapter.getRows({ range, sort: multiSort.by }),
      );
      expect(idsOf(read.rows)).toEqual(multiSort.ids);
    });

    // Abort handling is an intentional universal baseline guarantee for ALL
    // adapters regardless of their declared AdapterCapabilities, so this test
    // runs unconditionally.
    it("returns aborted results through GridError", async () => {
      const adapter = createAdapter();
      const controller = new AbortController();
      controller.abort();

      const result = await adapter.getRows(
        { range: rangeOf(adapter, 1) },
        { signal: controller.signal },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("aborted");
      }
    });

    it("groups and aggregates rows", async ({ skip }) => {
      const adapter = createAdapter();
      const { grouping, aggregations, totalCount } = adapter.capabilities;
      if (!grouping.enabled || !aggregations.enabled || !aggregations.functions.includes("sum")) {
        return skip("no grouping with sums");
      }
      if (!first || sum === undefined) return skip("no `groups` or `sum`");
      const read = await readAll(adapter, (range) =>
        adapter.getRows({
          range,
          groupBy: [{ field: first.by[0]! }],
          aggregations: [{ function: "sum", field: sum, as: "sum" }],
        }),
      );
      expect(read.first.kind).toBe("grouped");
      const figures = read.groups.map(
        ({ rowCount, aggregations: sums }) => [rowCount, rounded(Number(sums?.["sum"]))] as const,
      );
      if (first.by.length === 1) {
        expect(inOrder(figures)).toEqual(
          inOrder(first.ids.map((ids) => [ids.length, totalOf(sum, ids)] as const)),
        );
      } else {
        // The groups of the top level are not said: all of them together are all rows.
        expect(figures.reduce((total, [count]) => total + count, 0)).toBe(rows.length);
        expect(rounded(figures.reduce((total, [, value]) => total + value, 0))).toBe(
          totalOf(sum, idsOf(rows)),
        );
      }
      if (!isOwn) {
        expect(read.groups[0]).toMatchObject({
          kind: "group",
          key: "break",
          rowCount: 2,
          aggregations: { sum: 50 },
        });
      }
      // T0.9: totalCount is the logical leaf-row count; groupCount is the top-level group count.
      if (totalCount !== "none") {
        expect(read.first.totalCount).toBe(rows.length);
        expect(read.first.groupCount).toBe(read.groups.length);
      }
    });

    for (const grouping of groups.length > 0 ? groups : [undefined]) {
      const by = grouping ? ` by ${grouping.by.join(", ")}` : "";
      it(`a group${by} means its rows: the ones it brings, and the ones its path finds (INV-22)`, async ({
        skip,
      }) => {
        const declared = createAdapter().capabilities.grouping;
        if (!declared.enabled || !grouping) return skip("no grouping, or no `groups`");
        if (grouping.by.length > (declared.maxDepth ?? grouping.by.length)) {
          return skip("deeper than `grouping.maxDepth`");
        }
        const problems = await groupProblems({
          createAdapter,
          getRowId,
          groupBy: grouping.by,
          expected: grouping.ids,
        });
        expect(problems).toEqual([]);
      });
    }

    it("returns validation failures for unsupported sort fields", async ({ skip }) => {
      const adapter = createAdapter();
      // Without sorting the answer to an unknown field is not said.
      if (!adapter.capabilities.sorting.enabled) return skip("declares no sorting");
      const result = await adapter.getRows({
        range: rangeOf(adapter, 1),
        sort: [{ field: "missing" as Field<TRow>, direction: "asc" }],
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("validation");
      }
    });

    it("supports cursor pagination", async ({ skip }) => {
      const adapter = options.createCursorAdapter?.();
      if (!adapter?.capabilities.sorting.enabled) {
        return skip("no `createCursorAdapter`, or no sorting");
      }
      const page = async (cursor?: string, direction: "next" | "prev" = "next") => {
        const result = await adapter.getRows({
          range: { kind: "cursor", direction, limit: 2, ...(cursor !== undefined && { cursor }) },
          sort: [sort.by],
        });
        if (!result.ok) throw new Error(result.error.message);
        if (result.value.kind !== "flat") throw new Error("expected flat rows");
        return result.value;
      };

      const start = await page();
      expect(idsOf(start.rows)).toEqual(sort.ids.slice(0, 2));
      const after = start.nextCursor;
      if (after === undefined) throw new Error("expected a cursor after the first page");

      let last = start;
      let second: typeof start | undefined;
      const walked = idsOf(start.rows);
      const cursors = new Set<string>();
      while (walked.length < sort.ids.length && last.nextCursor !== undefined) {
        assertNewCursor(cursors, last.nextCursor);
        last = await page(last.nextCursor);
        second ??= last;
        if (last.rows.length === 0) break;
        walked.push(...idsOf(last.rows));
      }
      expect(walked).toEqual(sort.ids);
      expect(last.nextCursor).toBeUndefined();

      // Back from where the second page starts. A cursor that stands on a row, as those of Relay, is
      // another one than the one that led there. Without a `prevCursor` it is taken that they are one.
      const previous = await page(second?.prevCursor ?? after, "prev");
      expect(idsOf(previous.rows)).toEqual(sort.ids.slice(0, 2));
      expect(previous.prevCursor).toBeUndefined();
    });

    it("exportRows honors all-filtered scope without slicing when export is supported", async ({
      skip,
    }) => {
      const adapter = createAdapter();
      const format = adapter.capabilities.exportFormats[0];
      if (!adapter.exportRows || format === undefined) return skip("no export");
      const isFiltered = filters(adapter);
      const request: ExportRequest<TRow> = { scope: "all-filtered", format };
      if (isFiltered) request.filter = filter.where;
      if (adapter.capabilities.sorting.enabled) request.sort = [sort.by];

      const result = await adapter.exportRows(request);

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const { value } = result;
      const answer =
        typeof value === "object" && "kind" in value
          ? value
          : { kind: "download" as const, data: value };
      if (answer.kind === "job") return skip("a job has no file yet");
      const count = isFiltered ? filter.ids.length : rows.length;
      if (answer.rowCount !== undefined) expect(answer.rowCount).toBe(count);
      // Every row of the filter, so none was cut off by a page, and no other one. Only a text can be
      // read here.
      const texts = format === "csv" ? filter.exported : undefined;
      const others = format === "csv" && isFiltered ? filter.notExported : undefined;
      if (!texts && !others) {
        if (answer.rowCount === undefined) return skip("nothing to check the file by");
        return;
      }
      const file = await textOf(answer.data);
      for (const text of texts ?? []) expect(file).toContain(text);
      for (const text of others ?? []) expect(file).not.toContain(text);
    });

    // Selection seams (master plan §7.5): each is optional and gates its own case (INV-23).
    const all = (): Selection<TRow> => Sel.selectAll(Sel.empty<TRow>({ filter: filter.where }, []));
    const signal = new AbortController().signal;

    it("getRowIds returns the ids of an offset range in display order", async ({ skip }) => {
      const adapter = createAdapter();
      if (!adapter.getRowIds || !adapter.capabilities.sorting.enabled) {
        return skip("no `getRowIds`, or no sorting");
      }
      const range = { kind: "offset", offset: 1, limit: 2 } as const;
      const ids = await adapter.getRowIds({ query: { range, sort: [sort.by] }, range, signal });
      expect(ids).toEqual({ ok: true, value: sort.ids.slice(1, 3) });
    });

    it("countSelection counts exactly the rows a selection filter describes", async ({ skip }) => {
      const adapter = createAdapter();
      if (!adapter.countSelection || !filters(adapter)) {
        return skip("no `countSelection`, or no such filter");
      }
      const count = (selection: Selection<TRow>) =>
        adapter.countSelection!({ filter: Sel.toFilter(selection), signal });
      const found = filter.ids.length;
      expect(await count(all())).toEqual({ ok: true, value: found });
      expect(await count(Sel.toggleRow(all(), inside, null, false))).toEqual({
        ok: true,
        value: found - 1,
      });
      expect(await count(Sel.fromIds([outside, "missing"]))).toEqual({ ok: true, value: 1 });
      // An exception outside the scope changes nothing.
      expect(await count(Sel.toggleRow(all(), outside, null, false))).toEqual({
        ok: true,
        value: found,
      });
      expect(await count(Sel.fromIds([]))).toEqual({ ok: true, value: 0 });
    });

    it("summariseSelection aggregates the selected rows only", async ({ skip }) => {
      const adapter = createAdapter();
      if (!adapter.summariseSelection || !filters(adapter)) {
        return skip("no `summariseSelection`, or no such filter");
      }
      if (!first || sum === undefined) return skip("no `groups` or `sum`");
      const by = first.by[0]!;
      const selected = filter.ids.filter((id) => id !== inside);
      const summary = await adapter.summariseSelection({
        filter: Sel.toFilter(Sel.toggleRow(all(), inside, null, false)),
        dimensions: [{ field: sum, function: "sum", as: sum, by }],
        signal,
      });
      expect(summary.ok && summary.value).toMatchObject({
        count: selected.length,
        source: "adapter",
      });
      if (!summary.ok) return;
      // The rows of the suite itself are summed as numbers.
      if (!isOwn) {
        expect(summary.value.byDimension).toMatchObject([{ dimension: "break", value: 20 }]);
      }
      const parts = new Map<string, string[]>();
      for (const id of selected) {
        const part = String(valueOf(rowOf(id), by));
        parts.set(part, [...(parts.get(part) ?? []), id]);
      }
      expect(
        inOrder(
          summary.value.byDimension.map(
            ({ dimension, value }) => [String(dimension), rounded(Number(value))] as const,
          ),
        ),
      ).toEqual(inOrder([...parts].map(([part, ids]) => [part, totalOf(sum, ids)] as const)));
    });

    it("matches returns the ids that are in the query", async ({ skip }) => {
      const adapter = createAdapter();
      if (!adapter.matches || !filters(adapter)) return skip("no `matches`, or no such filter");
      const found = await adapter.matches({
        query: { filter: filter.where },
        ids: [inside, outside, "missing"],
        signal,
      });
      expect(found).toEqual({ ok: true, value: new Set([inside]) });
    });

    // Abort handling is an intentional universal baseline guarantee for ALL
    // adapters regardless of their declared AdapterCapabilities: it is skipped only
    // when there is no `exportRows`.
    it("exportRows returns an aborted error for a pre-aborted signal", async ({ skip }) => {
      const adapter = createAdapter();
      if (!adapter.exportRows) return skip("no export");
      const controller = new AbortController();
      controller.abort();
      const result = await adapter.exportRows(
        { scope: "all-filtered", format: "csv" },
        { signal: controller.signal },
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("aborted");
    });
  });
}
