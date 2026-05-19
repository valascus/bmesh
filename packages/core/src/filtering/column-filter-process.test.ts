import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { FilterExpr } from "../adapter/query";
import type { NormalizedColumn } from "../grid/column-overlay";
import { processColumnFilters } from "./column-filter-process";

interface Row {
  id: string;
  amount: number;
  status: string;
}

const amountColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "number" },
};

const statusColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "status",
  copyable: true,
  column: { id: "status", field: "status", type: "string" },
};

const viewOnlyColumn: NormalizedColumn<Row> = {
  kind: "view-only",
  id: "actions",
  overlay: { id: "actions", type: "actions", actions: [] },
  copyable: false,
};

const columns = [amountColumn, statusColumn, viewOnlyColumn] as const;

const expectOk = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("expected ok result");
  return result.value;
};

describe("processColumnFilters", () => {
  it("processes one column filter to one predicate", () => {
    const result = expectOk(
      processColumnFilters<Row>({
        columnFilters: { amount: { op: "gt", value: 10 } },
        programmaticFilter: undefined,
        columns,
        capabilities: defaultInMemoryCapabilities(),
      }),
    );

    expect(result.filter).toEqual({
      kind: "predicate",
      predicate: { field: "amount", op: "gt", value: 10 },
    });
    expect(result.columnFilters).toEqual({ amount: { op: "gt", value: 10 } });
    expect(result.warnings).toEqual([]);
  });

  it("processes two column filters to an and expression", () => {
    const result = expectOk(
      processColumnFilters<Row>({
        columnFilters: {
          amount: { op: "between", value: [10, 20] },
          status: { op: "contains", value: "open" },
        },
        programmaticFilter: undefined,
        columns,
        capabilities: defaultInMemoryCapabilities(),
      }),
    );

    expect(result.filter).toEqual({
      kind: "and",
      children: [
        { kind: "predicate", predicate: { field: "amount", op: "between", value: [10, 20] } },
        { kind: "predicate", predicate: { field: "status", op: "contains", value: "open" } },
      ],
    });
  });

  it("preserves programmatic filter when there are no column filters", () => {
    const programmaticFilter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: "eq", value: "open" },
    };

    const result = expectOk(
      processColumnFilters<Row>({
        columnFilters: undefined,
        programmaticFilter,
        columns,
        capabilities: defaultInMemoryCapabilities(),
      }),
    );

    expect(result.filter).toBe(programmaticFilter);
    expect(result.columnFilters).toBeUndefined();
  });

  it("and-merges processed column filters with a programmatic filter", () => {
    const programmaticFilter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: "neq", value: "closed" },
    };

    const result = expectOk(
      processColumnFilters<Row>({
        columnFilters: { amount: { op: "gte", value: 100 } },
        programmaticFilter,
        columns,
        capabilities: defaultInMemoryCapabilities(),
      }),
    );

    expect(result.filter).toEqual({
      kind: "and",
      children: [
        programmaticFilter,
        { kind: "predicate", predicate: { field: "amount", op: "gte", value: 100 } },
      ],
    });
  });

  it("rejects an existing view-only column id with a validation error", () => {
    const result = processColumnFilters<Row>({
      columnFilters: { actions: { op: "eq", value: "x" } },
      programmaticFilter: undefined,
      columns,
      capabilities: defaultInMemoryCapabilities(),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });

  it("drops a missing column id and returns a warning", () => {
    const result = expectOk(
      processColumnFilters<Row>({
        columnFilters: { missing: { op: "eq", value: "x" } },
        programmaticFilter: undefined,
        columns,
        capabilities: defaultInMemoryCapabilities(),
      }),
    );

    expect(result.filter).toBeUndefined();
    expect(result.columnFilters).toBeUndefined();
    expect(result.warnings).toEqual([
      {
        kind: "missing-column",
        columnId: "missing",
        message: 'Column filter for missing column "missing" was dropped.',
      },
    ]);
  });

  it("drops an unsupported operator and returns a warning", () => {
    const capabilities = {
      ...defaultInMemoryCapabilities(),
      filtering: { enabled: true, operators: ["eq"] as const },
    };

    const result = expectOk(
      processColumnFilters<Row>({
        columnFilters: { status: { op: "contains", value: "open" } },
        programmaticFilter: undefined,
        columns,
        capabilities,
      }),
    );

    expect(result.filter).toBeUndefined();
    expect(result.columnFilters).toBeUndefined();
    expect(result.warnings).toEqual([
      {
        kind: "unsupported-operator",
        columnId: "status",
        message:
          'Column filter operator "contains" is not supported for column "status" and was dropped.',
      },
    ]);
  });
});
