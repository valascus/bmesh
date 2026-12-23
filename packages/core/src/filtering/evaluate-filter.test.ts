import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { ColumnDef } from "../columns/column-def";
import { Operator } from "./operators";
import { evaluateFilter, validateFilter } from "./evaluate-filter";

interface Row {
  id: string;
  amount: number | null;
  status: string;
  active: boolean;
  settledAt?: Date;
  meta?: unknown;
}

const columns: ColumnDef<Row>[] = [
  { id: "amount", field: "amount", type: "number" },
  { id: "status", field: "status", type: "string" },
  { id: "active", field: "active", type: "boolean" },
  { id: "settledAt", field: "settledAt", type: "date" },
  { id: "meta", field: "meta", type: "custom" },
];

const context = { columns, capabilities: defaultInMemoryCapabilities() };

describe("evaluateFilter", () => {
  it("evaluates predicate and boolean filter nodes", () => {
    const row: Row = { id: "1", amount: 42, status: "matched", active: true };

    expect(
      evaluateFilter(
        {
          kind: "and",
          children: [
            { kind: "predicate", predicate: { field: "amount", op: Operator.Gte, value: 40 } },
            {
              kind: "not",
              child: {
                kind: "predicate",
                predicate: { field: "status", op: Operator.Contains, value: "break" },
              },
            },
          ],
        },
        row,
        context,
      ),
    ).toBe(true);
  });

  it("supports set, range, string, and null operators", () => {
    const row: Row = { id: "1", amount: null, status: "pending-review", active: false };

    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "status", op: Operator.In, value: ["pending-review"] },
        },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "status", op: Operator.StartsWith, value: "pending" },
        },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "status", op: Operator.EndsWith, value: "review" },
        },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "amount", op: Operator.IsNull } },
        row,
        context,
      ),
    ).toBe(true);
  });

  it("does not match null values for comparison operators", () => {
    const row: Row = { id: "1", amount: null, status: "pending-review", active: false };

    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "amount", op: Operator.Lte, value: 100 } },
        row,
        context,
      ),
    ).toBe(false);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "amount", op: Operator.Between, value: [0, 100] },
        },
        row,
        context,
      ),
    ).toBe(false);
  });

  it("does not match nullish string predicate values", () => {
    const row: Row = { id: "1", amount: 10, status: "pending-review", active: false };

    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "status", op: Operator.Contains, value: null } },
        row,
        context,
      ),
    ).toBe(false);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "status", op: Operator.StartsWith, value: undefined },
        },
        row,
        context,
      ),
    ).toBe(false);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "status", op: Operator.EndsWith, value: null } },
        row,
        context,
      ),
    ).toBe(false);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "status", op: Operator.Contains, value: "" } },
        row,
        context,
      ),
    ).toBe(true);
  });

  it("compares dates by timestamp for equality and set membership", () => {
    const row: Row = {
      id: "1",
      amount: 12,
      status: "matched",
      active: true,
      settledAt: new Date("2026-05-15T00:00:00.000Z"),
    };

    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: {
            field: "settledAt",
            op: Operator.Eq,
            value: new Date("2026-05-15T00:00:00.000Z"),
          },
        },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: {
            field: "settledAt",
            op: Operator.In,
            value: [new Date("2026-05-15T00:00:00.000Z")],
          },
        },
        row,
        context,
      ),
    ).toBe(true);
  });

  it("evaluates the remaining operator branches", () => {
    const row: Row = {
      id: "1",
      amount: 42,
      status: "pending-review",
      active: true,
      meta: { value: 1 },
    };

    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "active", op: Operator.Neq, value: false } },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 40 } },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 50 } },
        row,
        context,
      ),
    ).toBe(false);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "amount", op: Operator.Lt, value: 50 } },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "amount", op: Operator.Gte, value: 42 } },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "status", op: Operator.NotIn, value: ["matched"] },
        },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "status", op: Operator.In, value: "matched" } },
        row,
        context,
      ),
    ).toBe(false);
    expect(
      evaluateFilter(
        { kind: "predicate", predicate: { field: "amount", op: Operator.IsNotNull } },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "meta", op: Operator.Eq, value: "[object Object]" },
        },
        row,
        context,
      ),
    ).toBe(true);
  });

  it("evaluates or nodes and unknown fields", () => {
    const row: Row = { id: "1", amount: 42, status: "pending-review", active: true };

    expect(
      evaluateFilter(
        {
          kind: "or",
          children: [
            {
              kind: "predicate",
              predicate: { field: "status", op: Operator.Eq, value: "matched" },
            },
            { kind: "predicate", predicate: { field: "amount", op: Operator.Eq, value: 42 } },
          ],
        },
        row,
        context,
      ),
    ).toBe(true);
    expect(
      evaluateFilter(
        {
          kind: "predicate",
          predicate: { field: "missing" as keyof Row & string, op: Operator.Eq, value: 42 },
        },
        row,
        context,
      ),
    ).toBe(false);
  });

  it("rejects invalid operator and column type combinations", () => {
    const result = validateFilter(
      { kind: "predicate", predicate: { field: "active", op: Operator.Contains, value: "true" } },
      context,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("validation");
    }
  });

  it("validates filter trees and capability failures", () => {
    expect(
      validateFilter(
        { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "matched" } },
        {
          columns,
          capabilities: {
            ...defaultInMemoryCapabilities(),
            filtering: { enabled: false, operators: [] },
          },
        },
      ).ok,
    ).toBe(false);

    expect(
      validateFilter(
        {
          kind: "predicate",
          predicate: { field: "missing" as keyof Row & string, op: Operator.Eq, value: "matched" },
        },
        context,
      ).ok,
    ).toBe(false);

    expect(
      validateFilter(
        {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Contains, value: "match" },
        },
        {
          columns,
          capabilities: {
            ...defaultInMemoryCapabilities(),
            filtering: { enabled: true, operators: [Operator.Eq] },
          },
        },
      ).ok,
    ).toBe(false);

    expect(
      validateFilter(
        {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Contains, value: "match" },
        },
        {
          columns: columns.map((column) =>
            column.id === "status" ? { ...column, filterOperators: [Operator.Eq] } : column,
          ),
          capabilities: defaultInMemoryCapabilities(),
        },
      ).ok,
    ).toBe(false);

    expect(
      validateFilter(
        {
          kind: "and",
          children: [
            {
              kind: "predicate",
              predicate: { field: "status", op: Operator.Eq, value: "matched" },
            },
          ],
        },
        context,
      ).ok,
    ).toBe(true);
    expect(
      validateFilter(
        {
          kind: "or",
          children: [
            {
              kind: "predicate",
              predicate: {
                field: "missing" as keyof Row & string,
                op: Operator.Eq,
                value: "matched",
              },
            },
          ],
        },
        context,
      ).ok,
    ).toBe(false);
    expect(
      validateFilter(
        {
          kind: "not",
          child: {
            kind: "predicate",
            predicate: { field: "status", op: Operator.Eq, value: "matched" },
          },
        },
        context,
      ).ok,
    ).toBe(true);
  });
});

describe("selection filter nodes (master plan §7.1)", () => {
  const rows: Row[] = [
    { id: "a", amount: 1, status: "open", active: true },
    { id: "b", amount: 2, status: "open", active: true },
    { id: "c", amount: 3, status: "open", active: true },
  ];
  const withIds = { ...context, getRowId: (row: Row) => row.id };
  const matching = (expr: Parameters<typeof evaluateFilter<Row>>[0]) =>
    rows.filter((row) => evaluateFilter(expr, row, withIds)).map((row) => row.id);

  it("false matches no row", () => {
    expect(matching({ kind: "false" })).toEqual([]);
  });

  it("id-in matches by row id, and not(id-in) excludes them", () => {
    expect(matching({ kind: "id-in", ids: ["a", "c"] })).toEqual(["a", "c"]);
    expect(matching({ kind: "not", child: { kind: "id-in", ids: ["a", "c"] } })).toEqual(["b"]);
    expect(
      matching({
        kind: "and",
        children: [
          { kind: "predicate", predicate: { field: "amount", op: Operator.Gte, value: 2 } },
          { kind: "not", child: { kind: "id-in", ids: ["c"] } },
        ],
      }),
    ).toEqual(["b"]);
  });

  it("id-in matches nothing without a getRowId accessor", () => {
    expect(
      rows.filter((row) => evaluateFilter({ kind: "id-in", ids: ["a"] }, row, context)),
    ).toEqual([]);
  });

  it("validates false and id-in nodes", () => {
    expect(validateFilter({ kind: "false" }, context).ok).toBe(true);
    expect(validateFilter({ kind: "not", child: { kind: "id-in", ids: ["a"] } }, context).ok).toBe(
      true,
    );
  });
});

it("T-QS-16 money and number columns filter by amount, not as text (INV-10)", () => {
  const money: ColumnDef<{ v: unknown }>[] = [{ id: "v", field: "v", type: "currency" }];
  const amounts = ["9.00", "50.00", "100.00", "-7.5", 60, null, "", "9007199254740993.01"];
  const matching = (op: Operator, value: unknown, columns: ColumnDef<{ v: unknown }>[] = money) =>
    amounts.filter((v) =>
      evaluateFilter(
        { kind: "predicate", predicate: { field: "v", op, value } },
        { v },
        {
          columns,
          capabilities: defaultInMemoryCapabilities(),
        },
      ),
    );
  const number: ColumnDef<{ v: unknown }>[] = [{ id: "v", field: "v", type: "number" }];
  for (const columns of [money, number]) {
    for (const fifty of ["50.00", 50]) {
      expect(matching(Operator.Gt, fifty, columns)).toEqual(["100.00", 60, "9007199254740993.01"]);
    }
  }
  expect(matching(Operator.Between, ["-8", "9"])).toEqual(["9.00", "-7.5"]);
  expect(matching(Operator.Eq, "50")).toEqual(["50.00"]);
  expect(matching(Operator.In, [100, "60.0"])).toEqual(["100.00", 60]);
  // One minor unit apart, and the same as floats.
  expect(matching(Operator.Gt, "9007199254740993.00")).toEqual(["9007199254740993.01"]);
  expect(matching(Operator.Eq, "9007199254740993.00")).toEqual([]);
});

it("T-QS-22 what does not compare matches no comparison, and never every row", () => {
  const matching = (
    type: "currency" | "number" | "text",
    cells: readonly unknown[],
    op: Operator,
    value: unknown,
  ) =>
    cells.filter((v) =>
      evaluateFilter(
        { kind: "predicate", predicate: { field: "v", op, value } },
        { v },
        {
          columns: [{ id: "v", field: "v", type } as ColumnDef<{ v: unknown }>],
          capabilities: defaultInMemoryCapabilities(),
        },
      ),
    );
  const comparisons = [Operator.Gt, Operator.Gte, Operator.Lt, Operator.Lte];
  for (const type of ["currency", "number"] as const) {
    for (const cells of [
      [5, 2000, 0],
      ["5.00", "2000.00", "0"],
    ]) {
      for (const text of ["1,000", "abc", Number.NaN]) {
        for (const op of comparisons) expect(matching(type, cells, op, text)).toEqual([]);
        expect(matching(type, cells, Operator.Between, [text, 10])).toEqual([]);
        expect(matching(type, cells, Operator.Between, [0, text])).toEqual([]);
      }
    }
    // A cell that is no amount is in no range either.
    expect(matching(type, [Number.NaN, "n/a", 7], Operator.Gte, 1)).toEqual([7]);
    expect(matching(type, [Number.NaN, "n/a", 7], Operator.Lte, 9)).toEqual([7]);
  }
  expect(matching("text", ["b", "a", "c"], Operator.Gte, "b")).toEqual(["b", "c"]);
});
