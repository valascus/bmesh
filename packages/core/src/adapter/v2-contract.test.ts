import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  AdapterExportResult,
  AggregateValue,
  ColumnDef,
  DecimalString,
  ExportDataResult,
  ExportRequest,
  FilterExpr,
  FilterSlotName,
  GetRowsResponse,
  GridError,
  GridErrorKind,
  Query,
  RowIdResolverCapability,
  SelectionFilter,
} from "../index";
import { Operator } from "../index";

interface Row {
  id: string;
  amount: string;
  currency: string;
  status: string;
}

describe("v2 query/adapter contract types (master plan §7)", () => {
  it("accepts a full §7.11 query", () => {
    // Slots-derived filter: scope ∧ user ∧ ¬(excluded ids), the shape the grid AND-merges.
    const slots: Partial<Record<FilterSlotName, FilterExpr<Row>>> = {
      scope: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "open" } },
      "quick:unmatched": { kind: "not", child: { kind: "id-in", ids: ["r-1", "r-2"] } },
    };
    const filter: FilterExpr<Row> = {
      kind: "and",
      children: Object.values(slots).filter((expr) => expr !== undefined),
    };

    const query = {
      range: { kind: "offset", offset: 0, limit: 50 },
      filter,
      search: { text: "acme", fields: ["status", "amount"], mode: "contains" },
      sort: [{ field: "amount", direction: "desc", nulls: "last" }],
      groupBy: [{ field: "currency", direction: "desc" }],
      aggregations: [
        { field: "amount", function: "sum", as: "amount", by: ["status", "currency"] },
      ],
      params: { viewMode: 2, flags: [true, null], nested: { a: "b" } },
      computedColumns: [{ id: "net", expression: "amount - fee", dataType: "number" }],
      projection: ["id", "amount"],
    } satisfies Query<Row>;

    expectTypeOf(query).toMatchTypeOf<Query<Row>>();
    expect(query.groupBy[0]?.direction).toBe("desc");
  });

  it("extends FilterExpr with false and id-in nodes", () => {
    expectTypeOf<{ kind: "false" }>().toMatchTypeOf<FilterExpr<Row>>();
    expectTypeOf<{ kind: "id-in"; ids: readonly string[] }>().toMatchTypeOf<FilterExpr<Row>>();
    const selection: SelectionFilter<Row> = {
      kind: "expr",
      expr: { kind: "not", child: { kind: "id-in", ids: ["x"] } },
      idsOnly: false,
      computedColumns: [],
    };
    expect(selection.kind).toBe("expr");
  });

  it("adds D-28 error kinds and fields", () => {
    expectTypeOf<"timeout" | "auth" | "forbidden" | "not-found">().toMatchTypeOf<GridErrorKind>();
    const error: GridError = {
      kind: "forbidden",
      message: "no",
      status: 403,
      code: "E403",
      retryable: false,
    };
    expect(error.retryable).toBe(false);
  });

  it("carries aggregates, column value roles and export results", () => {
    const total = "-1234.50" as DecimalString;
    const aggregates: Record<string, AggregateValue> = {
      amount: [{ dimension: "GBP", dimensions: ["bank", "GBP"], value: total, count: 2 }],
    };
    const response: GetRowsResponse<Row> = { kind: "flat", rows: [], aggregates };
    expect(response.aggregates?.["amount"]).toHaveLength(1);

    const column: ColumnDef<Row> = {
      id: "net",
      type: "number",
      field: "amount",
      source: { kind: "computed", expression: "amount - fee" },
      sortValue: (row) => row.amount,
      searchText: false,
      serverKey: "net",
      system: false,
    };
    expect(column.serverKey).toBe("net");

    const request: ExportRequest<Row> = {
      scope: "selection",
      format: "csv",
      columns: ["id", "amount"],
      selectionFilter: { kind: "false" },
    };
    const job: AdapterExportResult = { kind: "job", status: "queued" };
    const data: ExportDataResult = {
      kind: "download",
      format: request.format,
      content: "",
      rowCount: 0,
    };
    expect([job.kind, data.kind]).toEqual(["job", "download"]);
    expectTypeOf<RowIdResolverCapability<Row>>().toHaveProperty("matches");
  });
});
