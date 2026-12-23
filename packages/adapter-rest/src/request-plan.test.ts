import { Operator, type FilterExpr, type Query } from "@bmesh/core";
import { UnsupportedQueryError } from "@bmesh/adapter-kit";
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

  const is = (op: Operator, value?: unknown, field: keyof Row = "status"): FilterExpr<Row> => ({
    kind: "predicate",
    predicate: { field, op, ...(value === undefined ? {} : { value }) },
  });
  const open = is(Operator.Eq, "open");

  it.each<[string, FilterExpr<Row>]>([
    ["or", { kind: "or", children: [open, is(Operator.Eq, "done")] }],
    ["not", { kind: "not", child: open }],
    ["an or within an and", { kind: "and", children: [open, { kind: "or", children: [] }] }],
    ["false", { kind: "false" }],
    ["id-in", { kind: "id-in", ids: ["1"] }],
    ["a kind of a later version", { kind: "later" } as never],
    [
      "the same condition twice",
      { kind: "and", children: [is(Operator.Neq, "a"), is(Operator.Neq, "b")] },
    ],
    ["null in a comparison", is(Operator.Gt, null)],
    ["no value", is(Operator.Eq)],
    ["an empty list", is(Operator.In, [])],
    ["a list with a comma in a value", is(Operator.In, ["a,b", "c"])],
    ["a list with null", is(Operator.In, ["a", null])],
    ["a number that JSON does not have", is(Operator.Gt, Number.NaN)],
    ["an object", is(Operator.Eq, { a: 1 })],
  ])("INV-5 refuses %s, which would give other rows", (_name, filter) => {
    expect(() => flattenFilterParams(filter)).toThrow(UnsupportedQueryError);
  });

  it("sends `eq null` as `isNull`: the grid opens the group without a value with it", () => {
    expect(flattenFilterParams(is(Operator.Eq, null))).toEqual({ "filter.status.isNull": "" });
    expect(flattenFilterParams(is(Operator.Neq, null))).toEqual({ "filter.status.isNotNull": "" });
    // Both of them together are one condition said twice.
    const both = [is(Operator.Eq, null), is(Operator.IsNull)];
    expect(flattenFilterParams({ kind: "and", children: both })).toEqual({
      "filter.status.isNull": "",
    });
  });

  it("flattens what means the same without its brackets", () => {
    const and: FilterExpr<Row> = {
      kind: "and",
      children: [
        { kind: "or", children: [open] },
        { kind: "and", children: [is(Operator.Gte, 1, "amount"), is(Operator.Lte, 5, "amount")] },
        is(Operator.IsNotNull),
      ],
    };
    expect(flattenFilterParams(and)).toEqual({
      "filter.status.eq": "open",
      "filter.amount.gte": "1",
      "filter.amount.lte": "5",
      "filter.status.isNotNull": "",
    });
    expect(flattenFilterParams({ kind: "and", children: [] })).toEqual({});
    expect(flattenFilterParams(open)).toEqual({ "filter.status.eq": "open" });
    expect(flattenFilterParams(is(Operator.In, ["a", "b"]))).toEqual({ "filter.status.in": "a,b" });
    const day = new Date(Date.UTC(2026, 2, 5));
    expect(flattenFilterParams(is(Operator.Gt, day))).toEqual({
      "filter.status.gt": "2026-03-05T00:00:00.000Z",
    });
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 5n, undefined])(
    "INV-5 the body refuses the value %s, which JSON would lose",
    (value) => {
      const filter: FilterExpr<Row> = { kind: "not", child: is(Operator.In, [1, value]) };
      expect(() => defaultEncodeFilter(filter)).toThrow(UnsupportedQueryError);
    },
  );

  it("the body has every node as it is", () => {
    const filter: FilterExpr<Row> = {
      kind: "or",
      children: [
        { kind: "not", child: open },
        { kind: "false" },
        { kind: "id-in", ids: ["1"] },
        is(Operator.Eq, null),
        is(Operator.IsNull),
      ],
    };
    expect(defaultEncodeFilter(filter)).toBe(filter);
  });
});
