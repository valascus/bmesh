import { describe, expect, it } from "vitest";
import {
  canonicalizeQuery,
  canonicalizeRange,
  canonicalizeViewQuery,
  validateSerializableValue,
} from "./query-key";
import { Operator } from "../filtering/operators";

describe("validateSerializableValue", () => {
  it.each([null, 1, "x", true, false, new Date("2026-01-01T00:00:00Z")])("accepts %s", (v) =>
    expect(validateSerializableValue(v).ok).toBe(true),
  );
  it.each([undefined, () => 0, Symbol("x"), 10n])("rejects %s", (v) =>
    expect(validateSerializableValue(v).ok).toBe(false),
  );
  it("recurses into arrays", () => {
    expect(validateSerializableValue([1, 2, () => 0]).ok).toBe(false);
  });
  it("recurses into plain objects", () => {
    expect(validateSerializableValue({ a: 1, b: { c: () => 0 } }).ok).toBe(false);
  });
  it("rejects class instances other than Date", () => {
    class Foo {}
    expect(validateSerializableValue(new Foo()).ok).toBe(false);
  });

  it("accepts nested serializable objects", () => {
    expect(
      validateSerializableValue({
        a: null,
        b: [true, false, new Date("2026-01-01T00:00:00Z")],
        c: { d: "x" },
      }).ok,
    ).toBe(true);
  });
});

describe("canonicalizeRange", () => {
  it("offset range hashes deterministically", () => {
    const a = canonicalizeRange({ kind: "offset", offset: 0, limit: 100 });
    const b = canonicalizeRange({ kind: "offset", offset: 0, limit: 100 });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });
  it("cursor range hashes deterministically", () => {
    const a = canonicalizeRange({ kind: "cursor", cursor: "abc", direction: "next", limit: 50 });
    const b = canonicalizeRange({ kind: "cursor", cursor: "abc", direction: "next", limit: 50 });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });
});

describe("canonicalizeViewQuery", () => {
  it("includes filter, sort, groupBy, aggregations; excludes range", () => {
    const q1 = {
      range: { kind: "offset", offset: 0, limit: 10 } as const,
      sort: [{ field: "amount", direction: "asc" }] as const,
    };
    const q2 = {
      range: { kind: "offset", offset: 100, limit: 10 } as const,
      sort: [{ field: "amount", direction: "asc" }] as const,
    };
    const a = canonicalizeViewQuery(q1);
    const b = canonicalizeViewQuery(q2);
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("preserves groupBy order", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      groupBy: [{ field: "region" }, { field: "product" }],
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      groupBy: [{ field: "product" }, { field: "region" }],
    });
    expect(a.ok && b.ok && a.value !== b.value).toBe(true);
  });

  it("normalizes aggregations by (function, field ?? '', as)", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      aggregations: [
        { function: "sum", field: "amount", as: "amountSum" },
        { function: "avg", field: "amount", as: "amountAvg" },
      ],
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      aggregations: [
        { function: "avg", field: "amount", as: "amountAvg" },
        { function: "sum", field: "amount", as: "amountSum" },
      ],
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("distinguishes aggregation aliases and undefined fields", () => {
    const a = canonicalizeViewQuery({
      aggregations: [
        { function: "count", as: "n" },
        { function: "sum", field: "amount", as: "total" },
      ],
    });
    const b = canonicalizeViewQuery({
      aggregations: [
        { function: "sum", field: "amount", as: "otherTotal" },
        { function: "count", as: "n" },
      ],
    });
    expect(a.ok && b.ok && a.value !== b.value).toBe(true);
  });

  it("light-flattens nested same-kind and/or", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "and",
        children: [
          {
            kind: "and",
            children: [
              { kind: "predicate", predicate: { field: "a", op: Operator.Eq, value: 1 } },
              { kind: "predicate", predicate: { field: "b", op: Operator.Eq, value: 2 } },
            ],
          },
          { kind: "predicate", predicate: { field: "c", op: Operator.Eq, value: 3 } },
        ],
      },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "and",
        children: [
          { kind: "predicate", predicate: { field: "a", op: Operator.Eq, value: 1 } },
          { kind: "predicate", predicate: { field: "b", op: Operator.Eq, value: 2 } },
          { kind: "predicate", predicate: { field: "c", op: Operator.Eq, value: 3 } },
        ],
      },
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("sorts and dedupes `in` value arrays (set semantics)", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "s", op: Operator.In, value: [3, 1, 2, 1] },
      },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "s", op: Operator.In, value: [1, 2, 3] },
      },
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("preserves order of `between` value arrays (positional)", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "n", op: Operator.Between, value: [10, 20] },
      },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "n", op: Operator.Between, value: [20, 10] },
      },
    });
    expect(a.ok && b.ok && a.value !== b.value).toBe(true);
  });

  it("encodes Date predicates stably", () => {
    const d = new Date("2026-01-01T00:00:00.000Z");
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: { kind: "predicate", predicate: { field: "ts", op: Operator.Eq, value: d } },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "ts", op: Operator.Eq, value: new Date(d) },
      },
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("encodes null, booleans, infinities, NaN, and plain objects stably", () => {
    const a = canonicalizeViewQuery({
      filter: {
        kind: "predicate",
        predicate: {
          field: "payload",
          op: Operator.Eq,
          value: { b: [Infinity, -Infinity, Number.NaN], a: null, c: true },
        },
      },
    });
    const b = canonicalizeViewQuery({
      filter: {
        kind: "predicate",
        predicate: {
          field: "payload",
          op: Operator.Eq,
          value: { c: true, a: null, b: [Infinity, -Infinity, Number.NaN] },
        },
      },
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("encodes not and is-null predicates", () => {
    const r = canonicalizeViewQuery({
      filter: {
        kind: "not",
        child: {
          kind: "predicate",
          predicate: { field: "deletedAt", op: Operator.IsNull },
        },
      },
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toContain("not(");
  });

  it("rejects invalid in and between predicate values", () => {
    expect(
      canonicalizeViewQuery({
        filter: {
          kind: "predicate",
          predicate: { field: "status", op: Operator.In, value: "open" },
        },
      }).ok,
    ).toBe(false);
    expect(
      canonicalizeViewQuery({
        filter: {
          kind: "predicate",
          predicate: { field: "amount", op: Operator.Between, value: 10 },
        },
      }).ok,
    ).toBe(false);
  });

  it("rejects predicates that require a missing value", () => {
    const r = canonicalizeViewQuery({
      filter: {
        kind: "predicate",
        predicate: { field: "amount", op: Operator.Eq },
      },
    });
    expect(r.ok).toBe(false);
  });

  it("rejects empty and/or as a validation error", () => {
    const r = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: { kind: "and", children: [] },
    });
    expect(r.ok).toBe(false);
  });

  it("rejects functions in predicate values", () => {
    const r = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "n", op: Operator.Eq, value: (() => 1) as unknown },
      },
    });
    expect(r.ok).toBe(false);
  });
});

describe("canonicalizeQuery", () => {
  it("differs when range differs but view-query is identical", () => {
    const v = { kind: "offset", offset: 0, limit: 10 } as const;
    const w = { kind: "offset", offset: 100, limit: 10 } as const;
    const a = canonicalizeQuery({ range: v });
    const b = canonicalizeQuery({ range: w });
    expect(a.ok && b.ok && a.value !== b.value).toBe(true);
  });
});

describe("canonicalizeViewQuery selection nodes (master plan §7.1)", () => {
  type Row = { id: string };

  it("keys id-in independently of id order and duplicates", () => {
    const a = canonicalizeViewQuery<Row>({ filter: { kind: "id-in", ids: ["b", "a", "b"] } });
    const b = canonicalizeViewQuery<Row>({ filter: { kind: "id-in", ids: ["a", "b"] } });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("distinguishes false, id-in and not(id-in)", () => {
    const keys = [
      canonicalizeViewQuery<Row>({ filter: { kind: "false" } }),
      canonicalizeViewQuery<Row>({ filter: { kind: "id-in", ids: ["a"] } }),
      canonicalizeViewQuery<Row>({
        filter: { kind: "not", child: { kind: "id-in", ids: ["a"] } },
      }),
    ].map((key) => (key.ok ? key.value : "error"));
    expect(new Set(keys).size).toBe(3);
    expect(keys).not.toContain("error");
  });
});
