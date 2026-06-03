import { Operator, type FilterExpr, type Query } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import { defaultEncodeFilter, flattenFilterParams, planRequest } from "./request-plan";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const ctx = {
  url: "http://api/rest/rows",
  encodeFilter: defaultEncodeFilter as (f: FilterExpr<Row>) => unknown,
};

describe("planRequest", () => {
  it("GETs a simple offset+sort query with no body (ADR-0013 default)", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 10, limit: 5 },
      sort: [{ field: "amount", direction: "desc" }],
    };
    const plan = planRequest(query, ctx);
    expect(plan.method).toBe("GET");
    expect(plan.body).toBeUndefined();
    expect(plan.url.startsWith("http://api/rest/rows?")).toBe(true);
    const params = new URL(plan.url).searchParams;
    expect(params.get("skip")).toBe("10");
    expect(params.get("take")).toBe("5");
    expect(params.get("sort")).toBe(JSON.stringify([{ field: "amount", direction: "desc" }]));
  });

  it("GETs a bare offset query with no sort", () => {
    const query: Query<Row> = { range: { kind: "offset", offset: 0, limit: 20 } };
    const plan = planRequest(query, ctx);
    expect(plan.method).toBe("GET");
    expect(plan.body).toBeUndefined();
    const params = new URL(plan.url).searchParams;
    expect(params.get("skip")).toBe("0");
    expect(params.get("take")).toBe("20");
  });

  it("POSTs and includes the encoded filter in the body when a filter is present", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 5 },
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
    };
    const plan = planRequest(query, ctx);
    expect(plan.method).toBe("POST");
    expect(plan.headers?.["content-type"]).toBe("application/json");
    const body = JSON.parse(plan.body ?? "{}") as { skip: number; take: number; filter: unknown };
    expect(body.skip).toBe(0);
    expect(body.take).toBe(5);
    expect(body.filter).toEqual(query.filter);
  });

  it("POSTs and includes groupBy and aggregations when grouped", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 5 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "sum" }],
    };
    const plan = planRequest(query, ctx);
    expect(plan.method).toBe("POST");
    const body = JSON.parse(plan.body ?? "{}") as { groupBy: unknown; aggregations: unknown };
    expect(body.groupBy).toEqual([{ field: "status" }]);
    expect(body.aggregations).toEqual([{ function: "sum", field: "amount", as: "sum" }]);
  });

  it("POSTs a cursor range and serializes the cursor in the body", () => {
    const query: Query<Row> = {
      range: { kind: "cursor", direction: "next", limit: 5 },
    };
    const plan = planRequest(query, ctx);
    expect(plan.method).toBe("POST");
    const body = JSON.parse(plan.body ?? "{}") as { range: unknown };
    expect(body.range).toEqual({ kind: "cursor", direction: "next", limit: 5 });
  });
});

describe("flattenFilterParams", () => {
  it("flattens a single predicate into dotted params", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    };
    expect(flattenFilterParams(filter)).toEqual({ "filter.status.eq": "break" });
  });

  it("flattens a shallow AND group", () => {
    const filter: FilterExpr<Row> = {
      kind: "and",
      children: [
        { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
        { kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 10 } },
      ],
    };
    expect(flattenFilterParams(filter)).toEqual({
      "filter.status.eq": "break",
      "filter.amount.gt": "10",
    });
  });
});
