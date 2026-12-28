import { describe, expect, it } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import { aggregateRows } from "./aggregate";
import { groupRows } from "./group-rows";

interface Row {
  id: string;
  desk: string;
  currency: string;
  amount: number;
}

const rows: Row[] = [
  { id: "1", desk: "A", currency: "USD", amount: 10 },
  { id: "2", desk: "A", currency: "EUR", amount: 30 },
  { id: "3", desk: "B", currency: "USD", amount: 20 },
];

const columns: ColumnDef<Row>[] = [
  { id: "desk", field: "desk", type: "string" },
  { id: "currency", field: "currency", type: "string" },
  { id: "amount", field: "amount", type: "currency" },
];

describe("aggregateRows", () => {
  it("calculates count, sum, average, min, and max", () => {
    expect(
      aggregateRows(
        rows,
        [
          { function: "count", as: "count" },
          { function: "sum", field: "amount", as: "sum" },
          { function: "avg", field: "amount", as: "avg" },
          { function: "min", field: "amount", as: "min" },
          { function: "max", field: "amount", as: "max" },
        ],
        columns,
      ),
    ).toEqual({ count: 3, sum: 60, avg: 20, min: 10, max: 30 });
  });

  it("returns null for sum and average when all values are nullish", () => {
    interface NullableRow {
      id: string;
      amount: number | null;
    }

    const nullableRows: NullableRow[] = [
      { id: "1", amount: null },
      { id: "2", amount: null },
    ];
    const nullableColumns: ColumnDef<NullableRow>[] = [
      { id: "amount", field: "amount", type: "number" },
    ];

    expect(
      aggregateRows(
        nullableRows,
        [
          { function: "sum", field: "amount", as: "sum" },
          { function: "avg", field: "amount", as: "avg" },
        ],
        nullableColumns,
      ),
    ).toEqual({ sum: null, avg: null });
  });

  it("returns null for missing or non-comparable aggregation values", () => {
    interface OddRow {
      id: string;
      amount: number;
      meta: unknown;
    }

    const oddRows: OddRow[] = [{ id: "1", amount: 1, meta: { nested: true } }];
    const oddColumns: ColumnDef<OddRow>[] = [
      { id: "amount", field: "amount", type: "number" },
      { id: "meta", field: "meta", type: "custom" },
    ];

    expect(
      aggregateRows(
        oddRows,
        [
          { function: "sum", field: "missing" as keyof OddRow & string, as: "missing" },
          { function: "min", field: "meta", as: "minMeta" },
        ],
        oddColumns,
      ),
    ).toEqual({ missing: null, minMeta: null });
  });

  it("preserves Date values for min and max aggregations", () => {
    interface DateRow {
      id: string;
      settledAt: Date;
    }

    const early = new Date("2026-05-14T00:00:00.000Z");
    const late = new Date("2026-05-16T00:00:00.000Z");
    const dateRows: DateRow[] = [
      { id: "late", settledAt: late },
      { id: "early", settledAt: early },
    ];
    const dateColumns: ColumnDef<DateRow>[] = [
      { id: "settledAt", field: "settledAt", type: "date" },
    ];

    expect(
      aggregateRows(
        dateRows,
        [
          { function: "min", field: "settledAt", as: "earliest" },
          { function: "max", field: "settledAt", as: "latest" },
        ],
        dateColumns,
      ),
    ).toEqual({ earliest: early, latest: late });
  });
});

describe("groupRows", () => {
  it("creates stable synthetic group rows for nested groups", () => {
    const groups = groupRows(
      rows,
      [{ field: "desk" }, { field: "currency" }],
      [{ function: "sum", field: "amount", as: "sum" }],
      columns,
    );

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      kind: "group",
      id: 'group:desk:string:"A"',
      level: 0,
      key: "A",
      rowCount: 2,
      aggregations: { sum: 40 },
    });
    expect(groups[0]?.children).toMatchObject({ kind: "groups" });
    const childGroups =
      groups[0]?.children && "groups" in groups[0].children ? groups[0].children.groups : [];
    expect(childGroups.map((group) => group.id)).toEqual([
      'group:desk:string:"A"|currency:string:"EUR"',
      'group:desk:string:"A"|currency:string:"USD"',
    ]);
  });

  it("T-GT-12 orders groups by key per level and keeps empty keys last in both directions", () => {
    const data = ["b", null, "a", "", "c"].map((desk, i) => ({
      id: String(i),
      desk: desk as string,
      currency: i % 2 === 0 ? "USD" : "EUR",
      amount: 1,
    }));
    const keys = (direction?: "asc" | "desc") =>
      groupRows(
        data as never,
        [{ field: "desk", ...(direction ? { direction } : {}) }] as never,
        [],
        columns,
      ).map((group) => group.key);
    expect(keys()).toEqual(["a", "b", "c", null, ""]);
    expect(keys("asc")).toEqual(["a", "b", "c", null, ""]);
    expect(keys("desc")).toEqual(["c", "b", "a", null, ""]);
  });

  it("stores group paths and inline child group rows", () => {
    const groups = groupRows(
      rows,
      [{ field: "desk" }, { field: "currency" }],
      [{ function: "sum", field: "amount", as: "sum" }],
      columns,
    );

    expect(groups[0]?.path).toEqual([{ field: "desk", key: "A" }]);
    expect(groups[0]?.children).toEqual({
      kind: "groups",
      groups: expect.arrayContaining([
        expect.objectContaining({
          id: 'group:desk:string:"A"|currency:string:"USD"',
          path: [
            { field: "desk", key: "A" },
            { field: "currency", key: "USD" },
          ],
        }),
      ]),
    });
  });

  it("stores inline leaf rows at the deepest grouped level", () => {
    const groups = groupRows(
      rows,
      [{ field: "desk" }, { field: "currency" }],
      [{ function: "sum", field: "amount", as: "sum" }],
      columns,
    );

    const deskGroups =
      groups[0]?.children && "groups" in groups[0].children ? groups[0].children.groups : [];
    const usdGroup = deskGroups.find((group) => group.key === "USD");

    expect(usdGroup?.children).toEqual({
      kind: "rows",
      rows: [rows[0]],
    });
  });

  it("encodes null, undefined, and NaN group keys distinctly", () => {
    interface KeyRow {
      id: string;
      key: unknown;
    }

    const keyRows: KeyRow[] = [
      { id: "null", key: null },
      { id: "undefined", key: undefined },
      { id: "nan", key: Number.NaN },
    ];
    const keyColumns: ColumnDef<KeyRow>[] = [{ id: "key", field: "key", type: "custom" }];

    const groups = groupRows(keyRows, [{ field: "key" }], [], keyColumns);

    expect(new Set(groups.map((group) => group.id)).size).toBe(3);
  });

  it("encodes bigint and symbol group keys without throwing or colliding", () => {
    interface KeyRow {
      id: string;
      key: unknown;
    }

    const symbolKey = Symbol("desk");
    const duplicateSymbolKey = Symbol("desk");
    const keyRows: KeyRow[] = [
      { id: "bigint", key: 1n },
      { id: "symbol", key: symbolKey },
      { id: "duplicate-symbol", key: duplicateSymbolKey },
    ];
    const keyColumns: ColumnDef<KeyRow>[] = [{ id: "key", field: "key", type: "custom" }];

    const groups = groupRows(keyRows, [{ field: "key" }], [], keyColumns);

    // Since 2026-12-28 a bigint is its text, as for the filter: 1n and "1" are one group.
    expect(groups.map((group) => group.id)).toEqual([
      'group:key:string:"1"',
      "group:key:symbol:desk#1",
      "group:key:symbol:desk#2",
    ]);
  });
});
