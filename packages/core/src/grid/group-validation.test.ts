import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { AggregationClause, GroupClause } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { validateAggregations, validateGroupBy } from "./group-validation";

interface Row {
  id: string;
  amount: number;
  desk: string;
}

const columns: ColumnDef<Row>[] = [
  { id: "amount", field: "amount", type: "number" },
  { id: "desk", field: "desk", type: "string" },
  { id: "actions", type: "actions", actions: [] },
  { id: "computed", type: "custom", valueGetter: (row) => row.amount * 2 },
];

const capabilities = (): AdapterCapabilities => defaultInMemoryCapabilities();

describe("validateGroupBy", () => {
  it("returns ok for undefined and empty groupBy", () => {
    const caps = capabilities();
    caps.grouping.enabled = false;

    expect(validateGroupBy(undefined, columns, caps.grouping).ok).toBe(true);
    expect(validateGroupBy([], columns, caps.grouping).ok).toBe(true);
  });

  it("rejects groupBy when grouping is disabled", () => {
    const caps = capabilities();
    caps.grouping.enabled = false;

    const result = validateGroupBy([{ field: "desk" }], columns, caps.grouping);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe("Grouping is not supported by this adapter.");
  });

  it("rejects groupBy deeper than maxDepth", () => {
    const caps = capabilities();
    caps.grouping.maxDepth = 1;

    const groupBy: GroupClause<Row>[] = [{ field: "desk" }, { field: "amount" }];
    const result = validateGroupBy(groupBy, columns, caps.grouping);

    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error.message).toBe("Grouping depth exceeds adapter capabilities.");
  });

  it("rejects an unknown group field", () => {
    const result = validateGroupBy(
      [{ field: "missing" as keyof Row & string }],
      columns,
      capabilities().grouping,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('Unknown group field "missing".');
  });

  it("rejects a group field without a field-backed schema column", () => {
    const result = validateGroupBy(
      [{ field: "computed" as keyof Row & string }],
      columns,
      capabilities().grouping,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('Unknown group field "computed".');
  });
});

describe("validateAggregations", () => {
  it("returns ok for undefined and empty aggregations", () => {
    const caps = capabilities();
    caps.aggregations.enabled = false;
    caps.aggregations.functions = [];

    expect(validateAggregations(undefined, columns, caps.aggregations).ok).toBe(true);
    expect(validateAggregations([], columns, caps.aggregations).ok).toBe(true);
  });

  it("rejects aggregations when aggregations are disabled", () => {
    const caps = capabilities();
    caps.aggregations.enabled = false;

    const result = validateAggregations(
      [{ function: "sum", field: "amount", as: "amountSum" }],
      columns,
      caps.aggregations,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toBe("Aggregations are not supported by this adapter.");
    }
  });

  it("rejects an unsupported aggregation function", () => {
    const result = validateAggregations(
      [
        {
          function: "median",
          field: "amount",
          as: "medianAmount",
        } as unknown as AggregationClause<Row>,
      ],
      columns,
      capabilities().aggregations,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('Aggregation "median" is not supported.');
  });

  it("allows count without a field", () => {
    const result = validateAggregations(
      [{ function: "count", as: "rowCount" }],
      columns,
      capabilities().aggregations,
    );

    expect(result.ok).toBe(true);
  });

  it("rejects non-count aggregations without a field", () => {
    const result = validateAggregations(
      [{ function: "sum", as: "amountSum" }],
      columns,
      capabilities().aggregations,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('Unknown aggregation field "".');
  });

  it("rejects non-count aggregations for unknown fields", () => {
    const result = validateAggregations(
      [{ function: "sum", field: "missing" as keyof Row & string, as: "amountSum" }],
      columns,
      capabilities().aggregations,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toBe('Unknown aggregation field "missing".');
  });
});
