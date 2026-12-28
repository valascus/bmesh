import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { AggregationClause, GroupClause } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { fitClauses, type CheckedClauses, type QueryMisfit } from "./check-query";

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

/** The kinds and texts of what does not fit. */
const check = (clauses: CheckedClauses<Row>, caps = capabilities()) => {
  const misfits: QueryMisfit[] = [];
  const kept = fitClauses(clauses, { columns, capabilities: caps, local: true }, misfits);
  return { kept, said: misfits.map(({ kind, message }) => `${kind}: ${message}`) };
};

describe("fitClauses: groups", () => {
  it("returns ok for undefined and empty groupBy", () => {
    const caps = capabilities();
    caps.grouping.enabled = false;

    expect(check({ groupBy: undefined }, caps).said).toEqual([]);
    expect(check({ groupBy: [] }, caps).said).toEqual([]);
  });

  it("rejects groupBy when grouping is disabled", () => {
    const caps = capabilities();
    caps.grouping.enabled = false;

    const { said } = check({ groupBy: [{ field: "desk" }] }, caps);

    expect(said).toEqual([
      'unsupported: The adapter does not declare "capabilities.grouping.enabled".',
    ]);
  });

  it("rejects groupBy deeper than maxDepth", () => {
    const caps = capabilities();
    caps.grouping.maxDepth = 1;

    const groupBy: GroupClause<Row>[] = [{ field: "desk" }, { field: "amount" }];
    const { said } = check({ groupBy }, caps);

    expect(said).toEqual([
      'unsupported: The adapter does not declare "level 2" in "capabilities.grouping.maxDepth".',
    ]);
  });

  it("rejects an unknown group field", () => {
    const { said } = check({ groupBy: [{ field: "missing" as keyof Row & string }] });

    expect(said).toEqual(['missing-column: Unknown group field "missing".']);
  });

  it("rejects a group field without a field-backed schema column", () => {
    const { said } = check({ groupBy: [{ field: "computed" as keyof Row & string }] });

    expect(said).toEqual(['missing-column: Unknown group field "computed".']);
  });
});

describe("fitClauses: sums", () => {
  it("returns ok for undefined and empty aggregations", () => {
    const caps = capabilities();
    caps.aggregations.enabled = false;
    caps.aggregations.functions = [];

    expect(check({ aggregations: undefined }, caps).said).toEqual([]);
    expect(check({ aggregations: [] }, caps).said).toEqual([]);
  });

  it("rejects aggregations when aggregations are disabled", () => {
    const caps = capabilities();
    caps.aggregations.enabled = false;

    const { said } = check(
      { aggregations: [{ function: "sum", field: "amount", as: "amountSum" }] },
      caps,
    );

    expect(said).toEqual([
      'unsupported: The adapter does not declare "capabilities.aggregations.enabled".',
    ]);
  });

  it("rejects an unsupported aggregation function", () => {
    const { said } = check({
      aggregations: [
        {
          function: "median",
          field: "amount",
          as: "medianAmount",
        } as unknown as AggregationClause<Row>,
      ],
    });

    expect(said).toEqual([
      'unsupported: The adapter does not declare "median" in "capabilities.aggregations.functions".',
    ]);
  });

  it("allows count without a field", () => {
    const { said } = check({ aggregations: [{ function: "count", as: "rowCount" }] });

    expect(said).toEqual([]);
  });

  it("rejects non-count aggregations without a field", () => {
    const { said } = check({ aggregations: [{ function: "sum", as: "amountSum" }] });

    expect(said).toEqual(['missing-column: Unknown aggregation field "".']);
  });

  it("rejects non-count aggregations for unknown fields", () => {
    const { said } = check({
      aggregations: [{ function: "sum", field: "missing" as keyof Row & string, as: "amountSum" }],
    });

    expect(said).toEqual(['missing-column: Unknown aggregation field "missing".']);
  });
});

describe("fitClauses: what fits", () => {
  it("keeps the same list when nothing is lost, and the order when something is", () => {
    const sort = [
      { field: "desk", direction: "asc" },
      { field: "amount", direction: "desc" },
    ] as const;
    expect(check({ sort }).kept.sort).toBe(sort);
    const ghost = { field: "ghost" as never, direction: "asc" } as const;
    expect(check({ sort: [sort[0], ghost, sort[1]] }).kept.sort).toEqual(sort);
  });
});
