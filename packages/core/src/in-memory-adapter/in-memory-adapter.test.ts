import { describe, expect, it, vi } from "vitest";
import type { Adapter, ColumnDef, Predicate, Query } from "../index";
import { InMemoryAdapter, Operator } from "../index";

interface Row {
  id: string;
  status: "break" | "matched";
  amount: number | null;
  note: string;
}

const rows: Row[] = [
  { id: "a", status: "break", amount: 20, note: "two" },
  { id: "b", status: "matched", amount: null, note: "empty" },
  { id: "c", status: "break", amount: 10, note: "one, quoted" },
];

const columns: ColumnDef<Row>[] = [
  { id: "status", header: "Status", field: "status", type: "enum", values: ["break", "matched"] },
  { id: "amount", header: "Amount", field: "amount", type: "number" },
  { id: "note", header: "Note", field: "note", type: "string" },
  {
    id: "actions",
    type: "actions",
    actions: [{ id: "open", label: "Open", scope: "row", onClick: () => undefined }],
  },
];

const createAdapter = (
  extra: Partial<ConstructorParameters<typeof InMemoryAdapter<Row>>[0]> = {},
) =>
  new InMemoryAdapter<Row>({
    rows,
    columns,
    getRowId: (row) => row.id,
    ...extra,
  });

describe("InMemoryAdapter", () => {
  it("implements the Adapter contract shape", async () => {
    const adapter: Adapter<Row> = createAdapter();
    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 2 } });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("flat");
      if (result.value.kind !== "flat") {
        throw new Error("expected flat rows");
      }
      expect(result.value.rows).toHaveLength(2);
      expect(result.value.totalCount).toBe(3);
    }
  });

  it("returns pinned rows and can omit totalCount by capability", async () => {
    const pinnedTop = [{ id: "top", status: "break" as const, amount: 999, note: "top" }];
    const pinnedBottom = [{ id: "bottom", status: "matched" as const, amount: 0, note: "bottom" }];
    const adapter = createAdapter({
      pinnedTop,
      pinnedBottom,
      capabilities: { totalCount: "none" },
    });

    pinnedTop.push({ id: "mutated-top", status: "break", amount: 1, note: "mutated" });
    pinnedBottom.push({ id: "mutated-bottom", status: "matched", amount: 2, note: "mutated" });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 1 } });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("flat");
      expect(result.value.pinnedTop).toEqual([
        { id: "top", status: "break", amount: 999, note: "top" },
      ]);
      expect(result.value.pinnedBottom).toEqual([
        { id: "bottom", status: "matched", amount: 0, note: "bottom" },
      ]);
      expect(result.value.totalCount).toBeUndefined();
    }
  });

  // D-23 changed this rule: nulls used to sort first descending; they are now last in both directions.
  it("T-QS-08: sorts nulls last in both directions", async () => {
    const adapter = createAdapter();

    const asc = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "amount", direction: "asc" }],
    });
    const desc = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "amount", direction: "desc" }],
    });

    expect(asc.ok && asc.value.kind === "flat" && asc.value.rows.map((row) => row.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(desc.ok && desc.value.kind === "flat" && desc.value.rows.map((row) => row.id)).toEqual([
      "a",
      "c",
      "b",
    ]);
  });

  it("honors the configured null sort policy", async () => {
    const adapter = createAdapter({ nullSortPolicy: "nulls-first" });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "amount", direction: "asc" }],
    });

    expect(
      result.ok && result.value.kind === "flat" && result.value.rows.map((row) => row.id),
    ).toEqual(["b", "c", "a"]);
  });

  it("sorts date values; equal values and nulls tie-break by row id (D-23)", async () => {
    interface DateSortRow {
      id: string;
      settledAt: Date | null;
    }

    const adapter = new InMemoryAdapter<DateSortRow>({
      rows: [
        { id: "null-a", settledAt: null },
        { id: "late", settledAt: new Date("2026-05-16T00:00:00.000Z") },
        { id: "early", settledAt: new Date("2026-05-15T00:00:00.000Z") },
        { id: "same", settledAt: new Date("2026-05-15T00:00:00.000Z") },
        { id: "null-b", settledAt: null },
      ],
      columns: [{ id: "settledAt", field: "settledAt", type: "date" }],
      getRowId: (row) => row.id,
    });

    const asc = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "settledAt", direction: "asc" }],
    });
    const desc = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "settledAt", direction: "desc" }],
    });

    expect(asc.ok && asc.value.kind === "flat" && asc.value.rows.map((row) => row.id)).toEqual([
      "early",
      "same",
      "late",
      "null-a",
      "null-b",
    ]);
    expect(desc.ok && desc.value.kind === "flat" && desc.value.rows.map((row) => row.id)).toEqual([
      "late",
      "early",
      "same",
      "null-a",
      "null-b",
    ]);
  });

  it("validates unsupported capabilities before execution", async () => {
    const adapter = createAdapter({ capabilities: { sorting: { enabled: false, multi: false } } });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "amount", direction: "asc" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
    }
  });

  it("supports cursor pagination with opaque cursors", async () => {
    const adapter = createAdapter({ pagination: "cursor" });
    const first = await adapter.getRows({ range: { kind: "cursor", direction: "next", limit: 2 } });
    expect(
      first.ok && first.value.kind === "flat" && first.value.rows.map((row) => row.id),
    ).toEqual(["a", "b"]);
    expect(first.ok && typeof first.value.nextCursor).toBe("string");

    if (!first.ok || !first.value.nextCursor) {
      throw new Error("expected next cursor");
    }

    const next = await adapter.getRows({
      range: { kind: "cursor", cursor: first.value.nextCursor, direction: "next", limit: 2 },
    });
    expect(next.ok && next.value.kind === "flat" && next.value.rows.map((row) => row.id)).toEqual([
      "c",
    ]);
    expect(next.ok && next.value.nextCursor).toBeUndefined();

    const prev = await adapter.getRows({
      range: { kind: "cursor", cursor: first.value.nextCursor, direction: "prev", limit: 2 },
    });
    expect(prev.ok && prev.value.kind === "flat" && prev.value.rows.map((row) => row.id)).toEqual([
      "a",
      "b",
    ]);
  });

  describe("T-LV-38 a cursor is a place, and follows every change", () => {
    const rowOf = (id: string) => ({ id });
    const cursorAdapter = (ids: string) =>
      new InMemoryAdapter<{ id: string }>({
        rows: [...ids].map(rowOf),
        columns: [{ id: "id", header: "Id", type: "string", field: "id" }],
        getRowId: (row) => row.id,
        pagination: "cursor",
      });
    const ask = async (
      adapter: ReturnType<typeof cursorAdapter>,
      cursor?: string,
      more: object = {},
    ) => {
      const result = await adapter.getRows({
        range: { kind: "cursor", ...(cursor && { cursor }), direction: "next", limit: 3 },
        ...more,
      });
      if (!result.ok || result.value.kind !== "flat") return { ids: "error", next: undefined };
      return {
        ids: result.value.rows.map((row) => row.id).join(""),
        next: result.value.nextCursor,
      };
    };

    it.each([
      ["a row came before it", "xabcdefg", "def"],
      ["a row before it went", "bcdefg", "def"],
      ["its own row went", "abdefg", "def"],
      ["its own row and the one before went", "adefg", "def"],
      ["its own row moved away", "abdefgc", "def"],
      ["a row came right behind it", "abcxdefg", "xde"],
      ["the row behind it went", "abcefg", "efg"],
      ["a row from behind it moved to the front", "fabcdeg", "deg"],
      ["everything before it went", "defg", "def"],
    ])("%s", async (_, after, page) => {
      const adapter = cursorAdapter("abcdefg");
      const { next } = await ask(adapter);
      adapter.setData([...after].map(rowOf));
      expect((await ask(adapter, next)).ids).toBe(page);
    });

    it("through several changes, and after a read next to the view", async () => {
      const adapter = cursorAdapter("abcdefg");
      const { next } = await ask(adapter);
      adapter.setData([..."abdefg"].map(rowOf));
      await adapter.getRows(
        {
          range: { kind: "cursor", direction: "next", limit: 3 },
          filter: { kind: "id-in", ids: ["a"] },
        },
        { reason: { kind: "aux", op: "materialise" } },
      );
      const patches = adapter.setData([..."xabdefg"].map(rowOf));
      expect(patches).toMatchObject([{ kind: "row-insert", rowId: "x", index: 0 }]);
      expect((await ask(adapter, next)).ids).toBe("def");
    });

    it("says so when nothing tells where it is, and the grid starts again", async () => {
      const adapter = cursorAdapter("abcdefg");
      const said: unknown[] = [];
      adapter.subscribe({ onInvalidate: (reason) => said.push(reason) });
      const { next } = await ask(adapter);
      await ask(adapter, undefined, { sort: [{ field: "id", direction: "desc" }] });
      expect((await ask(adapter, next)).ids).toBe("def"); // no row changed: it still holds
      await ask(adapter, undefined, { sort: [{ field: "id", direction: "desc" }] });
      adapter.setData([..."bcdefg"].map(rowOf));
      expect((await ask(adapter, next)).ids).toBe("error");
      expect(said).toHaveLength(1);
    });
  });

  it("validates malformed cursors and mismatched pagination modes", async () => {
    const cursorAdapter = createAdapter({ pagination: "cursor" });
    const malformed = await cursorAdapter.getRows({
      range: { kind: "cursor", cursor: "not-json", direction: "next", limit: 2 },
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.error.kind).toBe("adapter");
    }

    const invalidOffset = await cursorAdapter.getRows({
      range: {
        kind: "cursor",
        cursor: btoa(JSON.stringify({ offset: -1 })),
        direction: "next",
        limit: 2,
      },
    });
    expect(invalidOffset.ok).toBe(false);
    if (!invalidOffset.ok) {
      expect(invalidOffset.error.kind).toBe("adapter");
    }

    const offsetAdapter = createAdapter();
    const mismatched = await offsetAdapter.getRows({
      range: { kind: "cursor", direction: "next", limit: 2 },
    });
    expect(mismatched.ok).toBe(false);
    if (!mismatched.ok) {
      expect(mismatched.error.kind).toBe("validation");
    }

    const badLimit = await offsetAdapter.getRows({
      range: { kind: "offset", offset: 0, limit: -1 },
    });
    expect(badLimit.ok).toBe(false);
    if (!badLimit.ok) {
      expect(badLimit.error.kind).toBe("validation");
    }
  });

  it("validates invalid ranges and unknown query fields", async () => {
    const adapter = createAdapter();

    const badRange = await adapter.getRows({ range: { kind: "offset", offset: -1, limit: 1 } });
    expect(badRange.ok).toBe(false);

    const badSort = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 1 },
      sort: [{ field: "missing" as keyof Row & string, direction: "asc" }],
    });
    expect(badSort.ok).toBe(false);

    const badGroup = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 1 },
      groupBy: [{ field: "missing" as keyof Row & string }],
    });
    expect(badGroup.ok).toBe(false);

    const badFilter = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "amount", op: Operator.Contains, value: "20" },
      },
    });
    expect(badFilter.ok).toBe(false);
  });

  it("validates unsupported multi-sort, grouping depth, and aggregation clauses", async () => {
    const singleSort = createAdapter({
      capabilities: { sorting: { enabled: true, multi: false } },
    });
    const multiSort = await singleSort.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [
        { field: "status", direction: "asc" },
        { field: "amount", direction: "asc" },
      ],
    });
    expect(multiSort.ok).toBe(false);

    const shallowGrouping = createAdapter({
      capabilities: { grouping: { enabled: true, maxDepth: 1 } },
    });
    const tooDeep = await shallowGrouping.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }, { field: "amount" }],
    });
    expect(tooDeep.ok).toBe(false);

    const noSum = createAdapter({
      capabilities: { aggregations: { enabled: true, functions: ["count"] } },
    });
    const unsupportedAggregation = await noSum.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      aggregations: [{ function: "sum", field: "amount", as: "sum" }],
    });
    expect(unsupportedAggregation.ok).toBe(false);

    const unknownAggregationField = await createAdapter().getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      aggregations: [{ function: "sum", field: "missing" as keyof Row & string, as: "sum" }],
    });
    expect(unknownAggregationField.ok).toBe(false);
  });

  it("returns group rows for grouped queries", async () => {
    const adapter = createAdapter();
    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("grouped");
      if (result.value.kind !== "grouped") {
        throw new Error("expected grouped rows");
      }
      expect(result.value.groups[0]).toMatchObject({
        kind: "group",
        key: "break",
        rowCount: 2,
        aggregations: { amountSum: 30 },
      });
    }
  });

  it("reports leaf totalCount and top-level groupCount separately for grouped queries", async () => {
    const adapter = createAdapter();
    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("grouped");
      if (result.value.kind !== "grouped") {
        throw new Error("expected grouped rows");
      }
      // Three leaf rows across two status groups.
      expect(result.value.totalCount).toBe(3);
      expect(result.value.groupCount).toBe(2);
    }
  });

  it("paginates grouped responses and exposes cursors", async () => {
    const adapter = createAdapter({ pagination: "cursor" });

    const first = await adapter.getRows({
      range: { kind: "cursor", direction: "next", limit: 1 },
      groupBy: [{ field: "status" }],
    });

    expect(first.ok).toBe(true);
    if (!first.ok || !first.value.nextCursor) {
      throw new Error("expected grouped cursor page");
    }
    expect(first.value.kind).toBe("grouped");
    if (first.value.kind !== "grouped") {
      throw new Error("expected grouped response");
    }
    expect(first.value.groups).toHaveLength(1);

    const second = await adapter.getRows({
      range: { kind: "cursor", cursor: first.value.nextCursor, direction: "next", limit: 1 },
      groupBy: [{ field: "status" }],
    });

    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.kind).toBe("grouped");
      expect(second.value.nextCursor).toBeUndefined();
      expect(second.value.prevCursor).toBe(first.value.nextCursor);
    }
  });

  it("omits grouped totalCount when the capability disables total counts", async () => {
    const adapter = createAdapter({ capabilities: { totalCount: "none" } });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("grouped");
      expect(result.value.totalCount).toBeUndefined();
      if (result.value.kind === "grouped") {
        expect(result.value.groupCount).toBeUndefined();
      }
    }
  });

  it("setData tells of a field that has no column", async () => {
    interface Item {
      id: string;
      name: string;
      childCount: number;
    }
    const first: Item[] = [
      { id: "a", name: "A", childCount: 0 },
      { id: "b", name: "B", childCount: 0 },
    ];
    const adapter = new InMemoryAdapter<Item>({
      rows: first,
      columns: [{ id: "name", field: "name", type: "string" }],
      getRowId: (row) => row.id,
    });
    await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    const seen: unknown[] = [];
    adapter.subscribe({ onPatches: (patches) => seen.push(...patches) });
    const split = { ...first[0]!, childCount: 2 };
    adapter.setData([split, { ...first[1]! }]);
    expect(seen).toEqual([{ kind: "row-update", rowId: "a", row: split, previousRow: first[0] }]);
    // With a cell of the same row: the cell says how it changed, the row brings the rest.
    seen.length = 0;
    const renamed = { ...split, name: "A2", childCount: 3 };
    adapter.setData([renamed, first[1]!]);
    expect(seen).toMatchObject([
      { kind: "cell-update", rowId: "a", field: "name" },
      { kind: "row-update", rowId: "a", row: renamed },
    ]);
  });

  it("emits cell, insert, delete, and move patches from setData", () => {
    const adapter = createAdapter();
    const onPatches = vi.fn();
    adapter.subscribe({ onPatches });

    const patches = adapter.setData([
      { id: "c", status: "break", amount: 10, note: "one, quoted" },
      { id: "a", status: "break", amount: 25, note: "two" },
      { id: "d", status: "matched", amount: 5, note: "new" },
    ]);

    expect(patches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "row-delete", rowId: "b" }),
        expect.objectContaining({ kind: "row-move" }), // of "a" and "c" one passes the other
        expect.objectContaining({ kind: "cell-update", rowId: "a" }),
        expect.objectContaining({ kind: "row-insert", rowId: "d" }),
      ]),
    );
    expect(patches).toHaveLength(4);
    expect(patches).toContainEqual({
      kind: "cell-update",
      rowId: "a",
      field: "amount",
      value: 25,
      previousValue: 20,
    });
    expect(onPatches).toHaveBeenCalledWith(patches, undefined);
  });

  it("emits one cell patch for one changed field and no patches for unchanged stable rows", () => {
    const adapter = createAdapter();

    expect(adapter.setData(rows)).toEqual([]);

    const patches = adapter.setData([{ ...rows[0]!, amount: 21 }, rows[1]!, rows[2]!]);

    expect(patches).toEqual([
      {
        kind: "cell-update",
        rowId: "a",
        field: "amount",
        value: 21,
        previousValue: 20,
      },
    ]);
  });

  it("keeps active view patch merging bounded for a sparse update in a large flat view", async () => {
    const largeRows: Row[] = Array.from({ length: 25_000 }, (_, index) => ({
      id: String(index),
      status: index % 2 === 0 ? "break" : "matched",
      amount: index,
      note: `row ${index}`,
    }));
    const adapter = createAdapter({ rows: largeRows });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 50 } });
    expect(result.ok).toBe(true);

    // The best of five: what else the machine does only adds time.
    let best = Infinity;
    let previousValue = 0;
    for (let i = 0; i < 5; i += 1) {
      const next = largeRows.slice();
      next[0] = { ...next[0]!, amount: 999_999 + i };
      const start = performance.now();
      const patches = adapter.setData(next);
      best = Math.min(best, performance.now() - start);
      expect(patches).toEqual([
        { kind: "cell-update", rowId: "0", field: "amount", value: 999_999 + i, previousValue },
      ]);
      previousValue = 999_999 + i;
    }
    expect(best).toBeLessThan(250);
  });

  it("does not emit a cell patch when a Date instance is recreated with the same timestamp", () => {
    interface DateRow {
      id: string;
      settledAt: Date;
    }

    const adapter = new InMemoryAdapter<DateRow>({
      rows: [{ id: "a", settledAt: new Date("2026-05-15T00:00:00.000Z") }],
      columns: [{ id: "settledAt", field: "settledAt", type: "date" }],
      getRowId: (row) => row.id,
    });

    const patches = adapter.setData([{ id: "a", settledAt: new Date("2026-05-15T00:00:00.000Z") }]);

    expect(patches).toEqual([]);
  });

  it("emits row-move when the active sorted view changes order", async () => {
    const adapter = createAdapter();
    await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "amount", direction: "asc" }],
    });

    const patches = adapter.setData([
      { id: "a", status: "break", amount: 1, note: "two" },
      rows[1]!,
      rows[2]!,
    ]);

    expect(patches.filter(({ kind }) => kind === "row-move")).toEqual([
      { kind: "row-move", rowId: "a", fromIndex: 1, toIndex: 0 },
    ]);
  });

  it("emits active-view insert and delete patches when filter membership changes", async () => {
    const adapter = createAdapter();
    await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
      sort: [{ field: "amount", direction: "asc" }],
    });

    const patches = adapter.setData([
      { id: "a", status: "matched", amount: 20, note: "two" },
      { id: "b", status: "break", amount: 5, note: "empty" },
      rows[2]!,
    ]);

    expect(patches).toContainEqual({ kind: "row-delete", rowId: "a", row: rows[0], index: 1 });
    expect(patches).toContainEqual({
      kind: "row-insert",
      rowId: "b",
      row: { id: "b", status: "break", amount: 5, note: "empty" },
      index: 0,
    });
    expect(patches.some(({ kind }) => kind === "row-move")).toBe(false); // "c" only made room
  });

  it("filters structural raw patches out of active-view patch streams", async () => {
    const adapter = createAdapter();
    await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });

    const patches = adapter.setData([rows[2]!, rows[0]!, rows[1]!]);

    expect(patches).toEqual([{ kind: "row-move", rowId: "c", fromIndex: 2, toIndex: 0 }]);
  });

  // D-24 replaced the old "field values only" rule: the value model (sortValue, filterValue,
  // searchText) now drives query semantics; valueGetter stays display-only.
  it("keeps valueGetter display-only for query semantics (D-24)", async () => {
    const adapter = createAdapter({
      columns: [
        {
          id: "note",
          header: "Note",
          field: "note",
          type: "string",
          valueGetter: () => "computed",
        },
      ],
    });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "note", op: Operator.Eq, value: "computed" },
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe("flat");
      if (result.value.kind !== "flat") {
        throw new Error("expected flat rows");
      }
      expect(result.value.rows).toEqual([]);
    }
  });

  it("exports filtered and sorted CSV without actions columns", async () => {
    const adapter = createAdapter();
    const result = await adapter.exportRows({
      scope: "all-filtered",
      format: "csv",
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
      sort: [{ field: "amount", direction: "asc" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe('Status,Amount,Note\r\nbreak,10,"one, quoted"\r\nbreak,20,two');
    }
  });

  it("exportRows(all-filtered) exports every matching row, not just one page", async () => {
    const adapter = new InMemoryAdapter({
      rows: [
        { id: "1", status: "break", amount: 30 },
        { id: "2", status: "matched", amount: 10 },
        { id: "3", status: "break", amount: 20 },
      ],
      columns: [
        { id: "status", field: "status", type: "string" },
        { id: "amount", field: "amount", type: "number" },
      ],
      getRowId: (row) => row.id,
    });

    const result = await adapter.exportRows({
      scope: "all-filtered",
      format: "csv",
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
      sort: [{ field: "amount", direction: "asc" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe("status,amount\r\nbreak,20\r\nbreak,30");
    }
  });

  it("exportRows(grouped) emits leaf rows in GROUP order even when sort interleaves groups", async () => {
    // Group by status; sort by amount ascending. A globally-sorted flat export interleaves the
    // two groups (matched 5, break 10, matched 25, break 30). The grouped export must instead
    // cluster all of one group's leaves together, then the next group — each group's leaves
    // staying amount-sorted within the group. Groups are in key order (break,
    // matched) whatever the sort; the load-bearing fact is the clustering, NOT a globally-sorted
    // interleave.
    const adapter = new InMemoryAdapter({
      rows: [
        { id: "1", status: "break", amount: 30 },
        { id: "2", status: "matched", amount: 5 },
        { id: "3", status: "break", amount: 10 },
        { id: "4", status: "matched", amount: 25 },
      ],
      columns: [
        { id: "status", field: "status", type: "string" },
        { id: "amount", field: "amount", type: "number" },
      ],
      getRowId: (row) => row.id,
      capabilities: { grouping: { enabled: true, maxDepth: 4 } },
    });

    const result = await adapter.exportRows({
      scope: "all-filtered",
      format: "csv",
      groupBy: [{ field: "status" }],
      sort: [{ field: "amount", direction: "asc" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      // Clustered by group: both break leaves, then both matched leaves (each amount-sorted).
      expect(result.value).toBe("status,amount\r\nbreak,10\r\nbreak,30\r\nmatched,5\r\nmatched,25");
      // A globally-sorted (non-grouped) export would interleave the groups, e.g. matched,5 /
      // break,10 / matched,25 / break,30 — proving the fix clusters rather than sorts globally.
      expect(result.value).not.toBe(
        "status,amount\r\nmatched,5\r\nbreak,10\r\nmatched,25\r\nbreak,30",
      );
    }
  });

  it("exportRows aborts when the signal is already aborted", async () => {
    const adapter = new InMemoryAdapter({
      rows: [{ id: "1", status: "break", amount: 30 }],
      columns: [{ id: "amount", field: "amount", type: "number" }],
      getRowId: (row) => row.id,
    });
    const controller = new AbortController();
    controller.abort();
    const result = await adapter.exportRows(
      { scope: "all-filtered", format: "csv" },
      { signal: controller.signal },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
  });

  it("prefixes formula-like CSV values", async () => {
    const adapter = createAdapter({
      rows: [{ id: "x", status: "break", amount: 1, note: "=cmd" }],
    });

    const result = await adapter.exportRows({ scope: "all-filtered", format: "csv" });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe("Status,Amount,Note\r\nbreak,1,'=cmd");
    }
  });

  it("exports dates, nullish values, id headers, computed custom columns, and blank custom cells", async () => {
    interface ExportRow {
      id: string;
      settledAt: Date | null;
      note: string | null;
    }

    const adapter = new InMemoryAdapter<ExportRow>({
      // A day of the calendar is midnight on the clock of the user.
      rows: [{ id: "x", settledAt: new Date(2026, 4, 15), note: null }],
      columns: [
        { id: "settledAt", field: "settledAt", type: "date" },
        { id: "note", field: "note", type: "string" },
        { id: "computed", type: "custom", valueGetter: () => "+formula" },
        { id: "blank", type: "custom" },
      ],
      getRowId: (row) => row.id,
    });

    const result = await adapter.exportRows({ scope: "all-filtered", format: "csv" });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe("settledAt,note,computed,blank\r\n2026-05-15,,'+formula,");
    }
  });

  it("validates export format and aborts export through GridError", async () => {
    const adapter = createAdapter();
    const unsupported = await adapter.exportRows({ scope: "all-filtered", format: "xlsx" });
    expect(unsupported.ok).toBe(false);

    const controller = new AbortController();
    controller.abort();
    const aborted = await adapter.exportRows(
      { scope: "all-filtered", format: "csv" },
      { signal: controller.signal },
    );
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) {
      expect(aborted.error.kind).toBe("aborted");
    }
  });

  it("rejects xlsx export even if capabilities are overridden to include it", async () => {
    const adapter = createAdapter({ capabilities: { exportFormats: ["csv", "xlsx"] } });

    const result = await adapter.exportRows({ scope: "all-filtered", format: "xlsx" });

    expect(adapter.capabilities.exportFormats).toEqual(["csv"]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
    }
  });

  it("returns query-validation errors from export before CSV generation", async () => {
    const offsetAdapter = createAdapter();
    const queryError = await offsetAdapter.exportRows({
      scope: "all-filtered",
      format: "csv",
      filter: {
        kind: "predicate",
        predicate: { field: "amount", op: Operator.Contains, value: "20" },
      },
    });
    expect(queryError.ok).toBe(false);
    if (!queryError.ok) {
      expect(queryError.error.kind).toBe("validation");
    }
  });

  it("T-LV-118 tells a grouped grid the new values, and invalidates when rows came, went or moved", async () => {
    const adapter = createAdapter();
    const onInvalidate = vi.fn();
    const onPatches = vi.fn();
    const unsubscribe = adapter.subscribe({ onInvalidate, onPatches });

    await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
    });
    const changed = { ...rows[0]!, amount: 25 };
    const patches = adapter.setData([changed, rows[1]!, rows[2]!]);
    expect(patches).toEqual([
      expect.objectContaining({ kind: "cell-update", field: "amount", value: 25 }),
    ]);
    expect(onPatches).toHaveBeenCalledTimes(1);
    expect(onPatches.mock.calls[0]![1]).toMatchObject({ groupBy: [{ field: "status" }] });
    expect(onInvalidate).not.toHaveBeenCalled();
    // A row goes, one comes back, two change places.
    for (const next of [
      [changed, rows[1]!],
      [changed, rows[1]!, rows[2]!],
      [rows[1]!, changed, rows[2]!],
    ]) {
      onInvalidate.mockClear();
      expect(adapter.setData(next)).toEqual([]);
      expect(onInvalidate).toHaveBeenCalledTimes(1);
    }
    expect(onPatches).toHaveBeenCalledTimes(1);
    unsubscribe();
    adapter.setData([changed, rows[1]!, rows[2]!]);
    expect(onInvalidate).toHaveBeenCalledTimes(1);
  });

  it("T-LV-28 invalidates when most rows of a large list went to another place", async () => {
    const ids = Array.from({ length: 12_000 }, (_, i) => `r${i}`);
    const adapter = new InMemoryAdapter<{ id: string }>({
      rows: ids.map((id) => ({ id })),
      columns: [{ id: "id", header: "Id", type: "string", field: "id" }],
      getRowId: (row) => row.id,
    });
    const onInvalidate = vi.fn();
    const onPatches = vi.fn();
    adapter.subscribe({ onInvalidate, onPatches });
    await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(adapter.setData([...ids].reverse().map((id) => ({ id })))).toEqual([]);
    expect(onInvalidate).toHaveBeenCalledTimes(1);
    expect(onPatches).not.toHaveBeenCalled();
    // The next change is told from there.
    const next = [...ids].reverse().slice(1);
    expect(adapter.setData(next.map((id) => ({ id })))).toMatchObject([
      { kind: "row-delete", rowId: "r11999", index: 0 },
    ]);
  });

  it("validates unsupported grouping and aggregation capabilities", async () => {
    const noGrouping = createAdapter({ capabilities: { grouping: { enabled: false } } });
    const grouped = await noGrouping.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
    });
    expect(grouped.ok).toBe(false);

    const noAggregations = createAdapter({
      capabilities: { aggregations: { enabled: false, functions: [] } },
    });
    const aggregated = await noAggregations.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      aggregations: [{ function: "sum", field: "amount", as: "sum" }],
    });
    expect(aggregated.ok).toBe(false);
  });

  describe("materialised view cache", () => {
    const makeCountingRows = (amounts: readonly number[]) => {
      const counter = { reads: 0 };
      const make = (id: string, amount: number): Row => {
        const row = { id, status: "break", note: id } as Row;
        Object.defineProperty(row, "amount", {
          enumerable: true,
          get: () => {
            counter.reads++;
            return amount;
          },
        });
        return row;
      };
      return { counter, rows: amounts.map((amount, i) => make(`r${i}`, amount)), make };
    };
    const page = (offset: number, limit = 2) => ({
      range: { kind: "offset" as const, offset, limit },
      sort: [{ field: "amount" as const, direction: "asc" as const }],
    });
    const idsOf = (result: Awaited<ReturnType<InMemoryAdapter<Row>["getRows"]>>): string[] => {
      if (!result.ok || result.value.kind !== "flat") throw new Error("expected flat rows");
      return result.value.rows.map((row) => row.id);
    };

    it("reuses the sorted view across range requests with the same query", async () => {
      const { counter, rows: counting } = makeCountingRows([5, 3, 9, 1, 7]);
      const adapter = createAdapter({ rows: counting });

      expect(idsOf(await adapter.getRows(page(0)))).toEqual(["r3", "r1"]);
      const readsAfterFirst = counter.reads;
      expect(readsAfterFirst).toBeGreaterThan(0);

      expect(idsOf(await adapter.getRows(page(2)))).toEqual(["r0", "r4"]);
      expect(idsOf(await adapter.getRows(page(4)))).toEqual(["r2"]);
      expect(counter.reads).toBe(readsAfterFirst);
    });

    it("recomputes for a different query and keeps the previous view warm", async () => {
      const { counter, rows: counting } = makeCountingRows([5, 3, 9]);
      const adapter = createAdapter({ rows: counting });
      const desc = { ...page(0), sort: [{ field: "amount" as const, direction: "desc" as const }] };

      await adapter.getRows(page(0));
      await adapter.getRows(desc);
      const reads = counter.reads;
      expect(idsOf(await adapter.getRows(desc))).toEqual(["r2", "r0"]);
      expect(idsOf(await adapter.getRows(page(0)))).toEqual(["r1", "r0"]);
      expect(counter.reads).toBe(reads);
    });

    it("invalidates the cache on setData", async () => {
      const { counter, rows: counting, make } = makeCountingRows([5, 3, 9]);
      const adapter = createAdapter({ rows: counting });

      expect(idsOf(await adapter.getRows(page(0, 3)))).toEqual(["r1", "r0", "r2"]);
      const reads = counter.reads;

      adapter.setData([...counting, make("r3", 1)]);
      const readsAfterSetData = counter.reads;
      expect(readsAfterSetData).toBeGreaterThan(reads);

      expect(idsOf(await adapter.getRows(page(0, 4)))).toEqual(["r3", "r1", "r0", "r2"]);
    });

    it("keeps live view patches correct while the cache is warm", async () => {
      const adapter = createAdapter();
      const onPatches = vi.fn();
      adapter.subscribe({ onPatches });
      await adapter.getRows(page(0, 10));
      await adapter.getRows(page(0, 10));

      const patches = adapter.setData([{ ...rows[0]!, amount: 5 }, rows[1]!, rows[2]!]);

      expect(patches.map((patch) => patch.kind).sort()).toEqual(["cell-update", "row-move"]);
      expect(onPatches).toHaveBeenCalledWith(patches, expect.anything());
      const after = await adapter.getRows(page(0, 10));
      expect(idsOf(after)).toEqual(["a", "c", "b"]);
    });
  });

  describe("v2-07 query surface (D-23, D-24, D-20)", () => {
    interface Item {
      id: string;
      ref: string;
      note: string | null;
      amount: string | null;
      currency: string | null;
      side: string;
      done: number;
    }

    const items: Item[] = [
      { id: "i3", ref: "TX-3", note: "", amount: "100.10", currency: "GBP", side: "bank", done: 3 },
      {
        id: "i1",
        ref: "TX-1",
        note: "Alpha",
        amount: "9.5",
        currency: "USD",
        side: "bank",
        done: 1,
      },
      { id: "i4", ref: "TX-4", note: null, amount: null, currency: "GBP", side: "ledger", done: 0 },
      {
        id: "i2",
        ref: "TX-2",
        note: "beta",
        amount: "90071992547409.91",
        currency: "USD",
        side: "ledger",
        done: 2,
      },
      {
        id: "i5",
        ref: "TX-5",
        note: "Gamma",
        amount: "1200",
        currency: "JPY",
        side: "bank",
        done: 4,
      },
      {
        id: "i6",
        ref: "TX-6",
        note: "zeta",
        amount: "90071992547409.91",
        currency: "USD",
        side: "bank",
        done: 2,
      },
    ];

    const itemColumns: ColumnDef<Item>[] = [
      { id: "ref", field: "ref", type: "string" },
      { id: "note", field: "note", type: "string" },
      { id: "amount", field: "amount", type: "currency" },
      { id: "currency", field: "currency", type: "string" },
      { id: "side", field: "side", type: "enum", values: ["bank", "ledger"] },
      {
        id: "progress",
        type: "custom",
        valueGetter: (row) => `drawing-${row.done}`,
        sortValue: (row) => -row.done,
        filterValue: (row) => row.done * 25,
        searchText: (row) => `${row.done * 25}% done`,
        exportValue: (row) => `${row.done * 25}%`,
      },
    ];

    const itemAdapter = (
      extra: Partial<ConstructorParameters<typeof InMemoryAdapter<Item>>[0]> = {},
    ) =>
      new InMemoryAdapter<Item>({
        rows: items,
        columns: itemColumns,
        getRowId: (row) => row.id,
        ...extra,
      });

    const range = { kind: "offset" as const, offset: 0, limit: 100 };

    const ids = (result: Awaited<ReturnType<InMemoryAdapter<Item>["getRows"]>>) => {
      if (!result.ok || result.value.kind !== "flat") throw new Error("expected flat rows");
      return result.value.rows.map((row) => row.id);
    };

    it("T-QS-08: declares nulls last, search and per-dimension aggregates", () => {
      const adapter = itemAdapter();
      expect(adapter.capabilities.sorting.nulls).toBe("last");
      expect(adapter.capabilities.search).toEqual({ fields: "any", ignoresCase: true });
      expect(adapter.capabilities.aggregations.byDimension).toBe(true);
      expect(adapter.capabilities.aggregations.totalsDelivery).toBe("inline");
      // The legacy v1 policy cannot keep the always-last promise, so it says so (INV-23).
      expect(itemAdapter({ nullSortPolicy: "nulls-last-asc" }).capabilities.sorting.nulls).toBe(
        "db-default",
      );
    });

    it("T-QS-08: null, undefined and empty string sort last in both directions; nulls: first honoured", async () => {
      const adapter = itemAdapter();
      const asc = await adapter.getRows({ range, sort: [{ field: "note", direction: "asc" }] });
      const desc = await adapter.getRows({ range, sort: [{ field: "note", direction: "desc" }] });
      const first = await adapter.getRows({
        range,
        sort: [{ field: "note", direction: "desc", nulls: "first" }],
      });
      // "" and null tie as empty and fall back to the row id.
      expect(ids(asc)).toEqual(["i1", "i5", "i2", "i6", "i3", "i4"]);
      expect(ids(desc)).toEqual(["i6", "i2", "i5", "i1", "i3", "i4"]);
      expect(ids(first)).toEqual(["i3", "i4", "i6", "i2", "i5", "i1"]);
    });

    it("sorts money as exact decimals with a stable row-id tiebreak", async () => {
      const result = await itemAdapter().getRows({
        range,
        sort: [{ field: "amount", direction: "asc" }],
      });
      expect(ids(result)).toEqual(["i1", "i3", "i5", "i2", "i6", "i4"]);
    });

    it("D-24: sorts, filters and exports a derived column by its value model", async () => {
      const adapter = itemAdapter();
      const sorted = await adapter.getRows({
        range,
        sort: [{ field: "progress" as never, direction: "asc" }],
      });
      expect(ids(sorted)).toEqual(["i5", "i3", "i2", "i6", "i1", "i4"]);
      const filtered = await adapter.getRows({
        range,
        filter: {
          kind: "predicate",
          predicate: { field: "progress" as never, op: Operator.Gte, value: 75 },
        },
      });
      expect(ids(filtered)).toEqual(["i3", "i5"]);
      const csv = await adapter.exportRows({
        scope: "all-filtered",
        format: "csv",
        filter: { kind: "predicate", predicate: { field: "ref", op: Operator.Eq, value: "TX-1" } },
      });
      expect(csv.ok && csv.value).toBe(
        "ref,note,amount,currency,side,progress\r\nTX-1,Alpha,9.5,USD,bank,25%",
      );
    });

    it("T-CF-14 a filter on text ignores case, as the search does (R-PRO-35, R-PRO-36)", async () => {
      const adapter = itemAdapter();
      const search = await adapter.getRows({
        range,
        search: { text: "ALPHA", fields: ["note"], mode: "contains" },
      });
      expect(ids(search)).toEqual(["i1"]);
      for (const [op, value] of [
        [Operator.Contains, "ALPHA"],
        [Operator.StartsWith, "aLp"],
        [Operator.EndsWith, "PHA"],
      ] as const) {
        const filter = { kind: "predicate", predicate: { field: "note", op, value } } as const;
        expect(ids(await adapter.getRows({ range, filter }))).toEqual(["i1"]);
      }
      // "is" stays exact.
      const is = {
        kind: "predicate",
        predicate: { field: "note", op: "eq", value: "ALPHA" },
      } as const;
      expect(ids(await adapter.getRows({ range, filter: is }))).toEqual([]);
    });

    it("capabilities without a search: a search is refused with an error, it does not throw", async () => {
      // An app that wants the search as a filter (INV-23) takes the capability away from the adapter.
      const { search: _search, ...capabilities } = itemAdapter().capabilities;
      const adapter = Object.assign(itemAdapter(), { capabilities });
      const query = {
        range,
        search: { text: "alpha", fields: ["note"], mode: "contains" },
      } as const;
      await expect(adapter.getRows(query)).resolves.toEqual({
        ok: false,
        error: { kind: "validation", message: "Search is not supported by this adapter." },
      });
    });

    it("searches case-insensitively after trim over the query's fields, hidden ones included (OD-13)", async () => {
      const adapter = itemAdapter({
        columns: itemColumns.map((column) =>
          column.id === "note" ? { ...column, hidden: true } : column,
        ),
      });
      const byNote = await adapter.getRows({
        range,
        search: { text: "  ALPHA ", fields: ["ref", "note"], mode: "contains" },
      });
      expect(ids(byNote)).toEqual(["i1"]);
      const byProgress = await adapter.getRows({
        range,
        search: { text: "100% DONE", fields: ["progress"], mode: "contains" },
      });
      expect(ids(byProgress)).toEqual(["i5"]);
      // A field the query does not name is not searched.
      const notNamed = await adapter.getRows({
        range,
        search: { text: "alpha", fields: ["ref"], mode: "contains" },
      });
      expect(ids(notNamed)).toEqual([]);
      const blank = await adapter.getRows({
        range,
        search: { text: "  ", fields: ["ref"], mode: "contains" },
      });
      expect(ids(blank)).toHaveLength(items.length);
      const unknown = await adapter.getRows({
        range,
        search: { text: "x", fields: ["nope"], mode: "contains" },
      });
      expect(unknown.ok).toBe(false);
      const csv = await adapter.exportRows({
        scope: "all-filtered",
        format: "csv",
        search: { text: "gamma", fields: ["note"], mode: "contains" },
      });
      expect(csv.ok && csv.value.split("\r\n")).toHaveLength(2);
    });

    it("T-AG-02: returns exact per-currency aggregates over the full match, not the page", async () => {
      const result = await itemAdapter().getRows({
        range: { kind: "offset", offset: 0, limit: 1 },
        aggregations: [
          { function: "sum", field: "amount", as: "amountByCcy", by: "currency" },
          { function: "count", as: "rows", by: "currency" },
          { function: "count", as: "all" },
        ],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.aggregates).toEqual({
        amountByCcy: [
          { dimension: "GBP", value: "100.10", count: 1 },
          { dimension: "JPY", value: "1200", count: 1 },
          { dimension: "USD", value: "180143985094829.32", count: 3 },
        ],
        rows: [
          { dimension: "GBP", value: 2, count: 2 },
          { dimension: "JPY", value: 1, count: 1 },
          { dimension: "USD", value: 3, count: 3 },
        ],
        all: 6,
      });
    });

    it("T-AG-02: group subtotals carry exact per-dimension aggregates (two dimensions)", async () => {
      const result = await itemAdapter().getRows({
        range,
        groupBy: [{ field: "side" }],
        aggregations: [
          { function: "sum", field: "amount", as: "amount", by: ["side", "currency"] },
        ],
      });
      expect(result.ok).toBe(true);
      if (!result.ok || result.value.kind !== "grouped") throw new Error("expected groups");
      const bank = result.value.groups.find((group) => group.key === "bank");
      const ledger = result.value.groups.find((group) => group.key === "ledger");
      expect(bank?.aggregations.amount).toEqual([
        { dimension: "bank", dimensions: ["bank", "GBP"], value: "100.10", count: 1 },
        { dimension: "bank", dimensions: ["bank", "JPY"], value: "1200", count: 1 },
        { dimension: "bank", dimensions: ["bank", "USD"], value: "90071992547419.41", count: 2 },
      ]);
      expect(ledger?.aggregations.amount).toEqual([
        {
          dimension: "ledger",
          dimensions: ["ledger", "USD"],
          value: "90071992547409.91",
          count: 1,
        },
      ]);
      expect(result.value.aggregates?.amount).toHaveLength(4);
    });

    it("rejects per-dimension aggregates when the capability is off or the dimension is unknown", async () => {
      const off = itemAdapter({
        capabilities: { aggregations: { enabled: true, functions: ["sum"], byDimension: false } },
      });
      const offResult = await off.getRows({
        range,
        aggregations: [{ function: "sum", field: "amount", as: "a", by: "currency" }],
      });
      expect(offResult.ok).toBe(false);
      const unknown = await itemAdapter().getRows({
        range,
        aggregations: [{ function: "sum", field: "amount", as: "a", by: "nope" }],
      });
      expect(unknown.ok).toBe(false);
    });
  });
});

describe("a date column whose values are text with a time", () => {
  interface Dated {
    id: string;
    on: string;
  }
  const idsOf = async (
    texts: readonly string[],
    query: Partial<Query<Dated>>,
    values: Partial<ColumnDef<Dated>> = {},
  ) => {
    const adapter = new InMemoryAdapter<Dated>({
      rows: texts.map((on, index) => ({ id: String(index), on })),
      columns: [{ id: "on", field: "on", type: "date", ...values } as ColumnDef<Dated>],
      getRowId: ({ id }) => id,
    });
    const answer = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      ...query,
    });
    if (!answer.ok || answer.value.kind !== "flat") throw new Error("no rows");
    return answer.value.rows.map(({ id }) => id);
  };

  // Known and open: section 5.5 of docs/plans/v2-remaining-work.md has the price. `fails` tells when it holds.
  it.fails("finds a row by the day that its cell shows", async () => {
    // The cells say 3/4, 3/5 and 3/6; the date field of the filter sends a day.
    const texts = ["2026-03-04T09:30:00", "2026-03-05T09:30:00", "2026-03-06T09:30:00"];
    const by = (predicate: Predicate<Dated>) =>
      idsOf(texts, { filter: { kind: "predicate", predicate } });
    expect({
      eq: await by({ field: "on", op: "eq", value: "2026-03-05" }),
      lte: await by({ field: "on", op: "lte", value: "2026-03-05" }),
      between: await by({ field: "on", op: "between", value: ["2026-03-04", "2026-03-05"] }),
    }).toEqual({ eq: ["1"], lte: ["0", "1"], between: ["0", "1"] });
  });

  it.fails("sorts moments of different time zones by the moment", async () => {
    // 04:30 and 23:00 of the day before in UTC.
    const texts = ["2026-03-05T23:30:00-05:00", "2026-03-06T01:00:00+02:00"];
    expect(await idsOf(texts, { sort: [{ field: "on", direction: "asc" }] })).toEqual(["1", "0"]);
  });

  it("does both with the values that the column says, as the docs show", async () => {
    const values: Partial<ColumnDef<Dated>> = {
      filterValue: ({ on }) => on.slice(0, 10),
      sortValue: ({ on }) => Date.parse(on),
    };
    const filter = {
      kind: "predicate",
      predicate: { field: "on", op: "lte", value: "2026-03-05" },
    } as const;
    const days = ["2026-03-04T09:30:00", "2026-03-05T09:30:00", "2026-03-06T09:30:00"];
    expect(await idsOf(days, { filter }, values)).toEqual(["0", "1"]);
    const moments = ["2026-03-05T23:30:00-05:00", "2026-03-06T01:00:00+02:00"];
    const sort = [{ field: "on", direction: "asc" }] as const;
    expect(await idsOf(moments, { sort }, values)).toEqual(["1", "0"]);
  });
});
