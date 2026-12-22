import { describe, expect, it } from "vitest";
import type {
  AggregationClause,
  FilterExpr,
  GroupClause,
  Query,
  SortClause,
} from "../adapter/query";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { ColumnDef } from "../columns/column-def";
import { evaluateFilter } from "../filtering/evaluate-filter";
import { Operator } from "../filtering/operators";
import { canonicalFilterKey, canonicalQueryKey, rowBlockKey } from "./canonical-key";

type Row = { a: string; b: number; c: string; d: string };
type Q = Omit<Query<Row>, "range">;

const pred = (field: keyof Row, op: Operator, value?: unknown): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: value === undefined ? { field, op } : { field, op, value },
});
const key = (q: Q, o?: Parameters<typeof canonicalQueryKey>[1]): string => {
  const r = canonicalQueryKey<Row>(q, o);
  if (!r.ok) {
    throw new Error(r.error.message);
  }
  return r.value;
};

describe("canonicalQueryKey: equality table", () => {
  const f1 = pred("a", Operator.Eq, "x");
  const f2 = pred("b", Operator.Gt, 3);
  const f3 = pred("c", Operator.In, ["q", "p", "q"]);
  const f3b = pred("c", Operator.In, ["p", "q"]);

  const equal: [string, Q, Q][] = [
    [
      "empty query, empty facet lists",
      {},
      { sort: [], groupBy: [], aggregations: [], computedColumns: [] },
    ],
    [
      "and children order",
      { filter: { kind: "and", children: [f1, f2] } },
      { filter: { kind: "and", children: [f2, f1] } },
    ],
    [
      "or children order",
      { filter: { kind: "or", children: [f1, f2, f3] } },
      { filter: { kind: "or", children: [f3, f1, f2] } },
    ],
    [
      "nested and order and flatten",
      { filter: { kind: "and", children: [f1, { kind: "and", children: [f2, f3] }] } },
      { filter: { kind: "and", children: [f3b, f2, f1] } },
    ],
    [
      "duplicate and children",
      { filter: { kind: "and", children: [f1, f1, f2] } },
      { filter: { kind: "and", children: [f2, f1] } },
    ],
    [
      "id-in order and duplicates",
      { filter: { kind: "id-in", ids: ["b", "a", "b"] } },
      { filter: { kind: "id-in", ids: ["a", "b"] } },
    ],
    [
      "not wraps order-free child",
      { filter: { kind: "not", child: { kind: "and", children: [f1, f2] } } },
      { filter: { kind: "not", child: { kind: "and", children: [f2, f1] } } },
    ],
    [
      "sort nulls last equals absent (D-23)",
      { sort: [{ field: "a", direction: "asc", nulls: "last" }] },
      { sort: [{ field: "a", direction: "asc" }] },
    ],
    [
      "groupBy asc equals absent direction",
      { groupBy: [{ field: "a", direction: "asc" }] },
      { groupBy: [{ field: "a" }] },
    ],
    [
      "search text is trimmed",
      { search: { text: "  acme ", fields: ["a"], mode: "contains" } },
      { search: { text: "acme", fields: ["a"], mode: "contains" } },
    ],
    [
      "empty search text equals no search",
      { search: { text: "   ", fields: ["a", "b"], mode: "contains" } },
      {},
    ],
    [
      "search fields order and duplicates",
      { search: { text: "x", fields: ["b", "a", "b"], mode: "contains" } },
      { search: { text: "x", fields: ["a", "b"], mode: "contains" } },
    ],
    [
      "params key order, nested",
      { params: { z: 1, a: { y: [1, 2], x: null } } },
      { params: { a: { x: null, y: [1, 2] }, z: 1 } },
    ],
    ["empty params equals absent", { params: {} }, {}],
    [
      "computed columns order",
      {
        computedColumns: [
          { id: "n2", expression: "a+1", dataType: "number" },
          { id: "n1", expression: "b+1", dataType: "number" },
        ],
      },
      {
        computedColumns: [
          { id: "n1", expression: "b+1", dataType: "number" },
          { id: "n2", expression: "a+1", dataType: "number" },
        ],
      },
    ],
    [
      "projection ignored without visible option",
      { projection: ["a", "b"] },
      { projection: ["c"] },
    ],
  ];
  it.each(equal)("%s", (_name, a, b) => {
    expect(key(a)).toBe(key(b));
  });

  it("projection is order-free and unique under visible", () => {
    const o = { projection: "visible" } as const;
    expect(key({ projection: ["b", "a", "b"] }, o)).toBe(key({ projection: ["a", "b"] }, o));
  });

  it("aggregations are order-free and by string equals single-item array (groups key)", () => {
    const o = { for: "groups" } as const;
    const x: AggregationClause<Row>[] = [
      { function: "sum", field: "b", as: "s", by: "c" },
      { function: "count", as: "n" },
    ];
    const y: AggregationClause<Row>[] = [
      { function: "count", as: "n" },
      { function: "sum", field: "b", as: "s", by: ["c"] },
    ];
    expect(key({ aggregations: x }, o)).toBe(key({ aggregations: y }, o));
  });
});

describe("canonicalQueryKey: difference table", () => {
  const f1 = pred("a", Operator.Eq, "x");
  const f2 = pred("a", Operator.Eq, "y");
  const sortAsc: SortClause<Row>[] = [{ field: "a", direction: "asc" }];
  const g = (direction?: "asc" | "desc"): GroupClause<Row>[] => [
    direction === undefined ? { field: "a" } : { field: "a", direction },
  ];

  const different: [string, Q, Q][] = [
    ["filter value", { filter: f1 }, { filter: f2 }],
    ["filter vs none", { filter: f1 }, {}],
    [
      "and vs or",
      { filter: { kind: "and", children: [f1, f2] } },
      { filter: { kind: "or", children: [f1, f2] } },
    ],
    ["not", { filter: f1 }, { filter: { kind: "not", child: f1 } }],
    ["false vs none", { filter: { kind: "false" } }, {}],
    ["false vs id-in empty", { filter: { kind: "false" } }, { filter: { kind: "id-in", ids: [] } }],
    [
      "id-in ids",
      { filter: { kind: "id-in", ids: ["a"] } },
      { filter: { kind: "id-in", ids: ["b"] } },
    ],
    ["sort direction", { sort: sortAsc }, { sort: [{ field: "a", direction: "desc" }] }],
    [
      "sort nulls first vs last",
      { sort: sortAsc },
      { sort: [{ field: "a", direction: "asc", nulls: "first" }] },
    ],
    [
      "sort clause order is meaningful",
      {
        sort: [
          { field: "a", direction: "asc" },
          { field: "b", direction: "asc" },
        ],
      },
      {
        sort: [
          { field: "b", direction: "asc" },
          { field: "a", direction: "asc" },
        ],
      },
    ],
    ["groupBy direction", { groupBy: g("asc") }, { groupBy: g("desc") }],
    ["groupBy presence", { groupBy: g() }, {}],
    [
      "search text",
      { search: { text: "a", fields: ["a"], mode: "contains" } },
      { search: { text: "b", fields: ["a"], mode: "contains" } },
    ],
    [
      "search fields",
      { search: { text: "a", fields: ["a"], mode: "contains" } },
      { search: { text: "a", fields: ["a", "b"], mode: "contains" } },
    ],
    ["params value", { params: { m: 1 } }, { params: { m: 2 } }],
    ["params key", { params: { m: 1 } }, { params: { n: 1 } }],
    ["params string vs number", { params: { m: "1" } }, { params: { m: 1 } }],
    [
      "computed expression",
      { computedColumns: [{ id: "n", expression: "a+1", dataType: "number" }] },
      { computedColumns: [{ id: "n", expression: "a+2", dataType: "number" }] },
    ],
    [
      "computed data type",
      { computedColumns: [{ id: "n", expression: "a", dataType: "number" }] },
      { computedColumns: [{ id: "n", expression: "a", dataType: "string" }] },
    ],
    [
      "computed id",
      { computedColumns: [{ id: "n", expression: "a", dataType: "number" }] },
      { computedColumns: [{ id: "m", expression: "a", dataType: "number" }] },
    ],
  ];
  it.each(different)("%s", (_name, a, b) => {
    expect(key(a)).not.toBe(key(b));
  });

  it("projection differs under visible, and is absent from the key otherwise", () => {
    const o = { projection: "visible" } as const;
    expect(key({ projection: ["a"] }, o)).not.toBe(key({ projection: ["a", "b"] }, o));
    expect(key({ projection: ["a"] }, o)).not.toBe(key({}, o));
  });

  it("aggregation facets differ in the groups key", () => {
    const o = { for: "groups" } as const;
    const base: AggregationClause<Row> = { function: "sum", field: "b", as: "s" };
    expect(key({ aggregations: [base] }, o)).not.toBe(
      key({ aggregations: [{ ...base, function: "avg" }] }, o),
    );
    expect(key({ aggregations: [base] }, o)).not.toBe(
      key({ aggregations: [{ ...base, by: "c" }] }, o),
    );
    expect(key({ aggregations: [base] }, o)).not.toBe(
      key({ aggregations: [{ ...base, as: "t" }] }, o),
    );
  });

  it("the three scopes never collide", () => {
    const keys = new Set(
      (["rows", "groups", "totals"] as const).map((scope) => key({}, { for: scope })),
    );
    expect(keys.size).toBe(3);
  });

  it("rejects non-serialisable params and empty and/or", () => {
    const bad = canonicalQueryKey<Row>({ params: { f: (() => 0) as never } });
    expect(bad.ok).toBe(false);
    const empty = canonicalQueryKey<Row>({ filter: { kind: "and", children: [] } });
    expect(empty.ok).toBe(false);
  });
});

describe("E-9 canonically equal filter", () => {
  it("a reordered, duplicated, regrouped filter has the same key as the current one", () => {
    const a = pred("a", Operator.Eq, "x");
    const b = pred("b", Operator.Gt, 3);
    const c = pred("c", Operator.In, ["p", "q"]);
    const current: Q = { filter: { kind: "and", children: [a, b, c] } };
    const next: Q = {
      filter: {
        kind: "and",
        children: [{ kind: "and", children: [c, b] }, a, pred("c", Operator.In, ["q", "p", "p"])],
      },
    };
    expect(key(next)).toBe(key(current));
  });
});

describe("T-FD-09 row-block key excludes aggregations", () => {
  const aggs: AggregationClause<Row>[] = [{ function: "sum", field: "b", as: "total", by: "c" }];

  it("rows key ignores aggregations; groups and totals keys include them", () => {
    const withAggs: Q = { sort: [{ field: "a", direction: "asc" }], aggregations: aggs };
    const without: Q = { sort: [{ field: "a", direction: "asc" }] };
    expect(key(withAggs, { for: "rows" })).toBe(key(without, { for: "rows" }));
    expect(key(withAggs)).toBe(key(without));
    expect(key(withAggs, { for: "groups" })).not.toBe(key(without, { for: "groups" }));
    expect(key(withAggs, { for: "totals" })).not.toBe(key(without, { for: "totals" }));
  });

  it("rowBlockKey picks groups when grouped and rows otherwise", () => {
    const q: Q = { groupBy: [{ field: "a" }], aggregations: aggs };
    expect(rowBlockKey(q, true)).toEqual(canonicalQueryKey(q, { for: "groups" }));
    expect(rowBlockKey(q, false)).toEqual(canonicalQueryKey(q, { for: "rows" }));
    const flatNoAggs: Q = { groupBy: [{ field: "a" }] };
    expect(rowBlockKey(q, false)).toEqual(rowBlockKey(flatNoAggs, false));
    expect(rowBlockKey(q, true)).not.toEqual(rowBlockKey(flatNoAggs, true));
  });
});

describe("property: determinism and order independence", () => {
  // Small seeded PRNG (mulberry32): no extra dependency, reproducible failures.
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const fields: (keyof Row)[] = ["a", "b", "c", "d"];

  const shuffle = <T>(items: readonly T[], next: () => number): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [out[i], out[j]] = [out[j] as T, out[i] as T];
    }
    return out;
  };
  const pick = <T>(items: readonly T[], next: () => number): T =>
    items[Math.floor(next() * items.length)] as T;

  const randomPredicate = (next: () => number): FilterExpr<Row> => {
    const field = pick(fields, next);
    switch (Math.floor(next() * 4)) {
      case 0:
        return pred(field, Operator.Eq, `v${Math.floor(next() * 5)}`);
      case 1:
        return pred(field, Operator.In, [1, 2, 3, 4].filter(() => next() > 0.4).concat([9]));
      case 2:
        return pred(field, Operator.IsNull);
      default:
        return { kind: "id-in", ids: ["x", "y", "z"].filter(() => next() > 0.3) };
    }
  };

  /** Returns a random query and a permuted twin that must have the same key. */
  const randomPair = (seed: number): [Q, Q] => {
    const next = rng(seed);
    const kids = Array.from({ length: 2 + Math.floor(next() * 3) }, () => randomPredicate(next));
    const searchFields = fields.filter(() => next() > 0.3);
    const params: Record<string, number | string> = {
      p1: Math.floor(next() * 3),
      p2: "s",
      p3: Math.floor(next() * 2),
    };
    const computed = ["c1", "c2", "c3"].map((id) => ({
      id,
      expression: `e${Math.floor(next() * 3)}`,
      dataType: "number" as const,
    }));
    const aggregations: AggregationClause<Row>[] = [
      { function: "sum", field: "b", as: "s", by: ["c", "d"] },
      { function: "count", as: "n" },
      { function: "max", field: "b", as: "m" },
    ];
    const proj = fields.filter(() => next() > 0.3);
    const sort: SortClause<Row>[] = [{ field: "a", direction: next() > 0.5 ? "asc" : "desc" }];
    const base: Q = {
      filter: { kind: pick(["and", "or"] as const, next), children: kids },
      search: { text: " term ", fields: searchFields, mode: "contains" },
      sort,
      groupBy: [{ field: "c", direction: "asc" }],
      aggregations,
      params,
      computedColumns: computed,
      projection: proj,
    };
    const twin: Q = {
      filter: { kind: (base.filter as { kind: "and" | "or" }).kind, children: shuffle(kids, next) },
      search: { text: "term", fields: shuffle(searchFields, next), mode: "contains" },
      sort,
      groupBy: [{ field: "c" }],
      aggregations: shuffle(aggregations, next),
      params: Object.fromEntries(shuffle(Object.entries(params), next)),
      computedColumns: shuffle(computed, next),
      projection: shuffle(proj, next),
    };
    return [base, twin];
  };

  it("is deterministic and invariant under permuting order-free parts (300 seeds)", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const [base, twin] = randomPair(seed);
      for (const scope of ["rows", "groups", "totals"] as const) {
        for (const projection of ["all", "visible"] as const) {
          const o = { for: scope, projection } as const;
          const k = key(base, o);
          expect(key(base, o), `seed ${seed} determinism`).toBe(k);
          expect(key(twin, o), `seed ${seed} ${scope}/${projection} permutation`).toBe(k);
        }
      }
    }
  });

  it("changing an ordered facet changes the key (300 seeds)", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const [base] = randomPair(seed);
      const flipped: Q = {
        ...base,
        sort: [{ field: "a", direction: base.sort?.[0]?.direction === "asc" ? "desc" : "asc" }],
      };
      expect(key(flipped), `seed ${seed}`).not.toBe(key(base));
    }
  });
});

it("T-QS-15 the same filter twice is that filter once", () => {
  const eu = { kind: "predicate", predicate: { field: "region", op: "eq", value: "EU" } } as const;
  for (const kind of ["and", "or"] as const) {
    expect(canonicalFilterKey({ kind, children: [eu, eu] })).toEqual(canonicalFilterKey(eu));
  }
});

it("T-QS-15 an invalid Date is a validation error, in a filter and in params", () => {
  const value = new Date(Number.NaN);
  const filter = { kind: "predicate", predicate: { field: "a", op: "eq", value } } as const;
  expect(canonicalFilterKey(filter)).toMatchObject({ ok: false, error: { kind: "validation" } });
  expect(canonicalQueryKey({ params: { at: value as never } })).toMatchObject({ ok: false });
});

it("T-QS-15 column ids with separators in them cannot make two queries one key", () => {
  const sorts = (...fields: string[]) =>
    canonicalQueryKey({ sort: fields.map((field) => ({ field, direction: "asc" })) } as never);
  expect(sorts("a:asc:last,b")).not.toEqual(sorts("a", "b"));
  const groups = (...fields: string[]) =>
    canonicalQueryKey({ groupBy: fields.map((field) => ({ field })) } as never);
  expect(groups("a:asc,b")).not.toEqual(groups("a", "b"));
});

type FuzzRow = Record<string, unknown> & { id: string };
it("T-QS-15 filters with one key select the same rows (fuzz)", () => {
  let seed = 7;
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  const fields = ["x", "y", "x.y", 'q"', "z z"];
  const values = [null, "", "1", 1, 0, "a,b", new Date(0), "1970-01-01T00:00:00.000Z", 1.5, "1.50"];
  const data = Array.from({ length: 60 }, (_, i) => ({
    id: String(i),
    ...Object.fromEntries(fields.map((f) => [f, values[rnd(values.length)]])),
  })) as FuzzRow[];
  const cols = fields.map((f) => ({
    id: f,
    field: f,
    type: "custom",
  })) as never as ColumnDef<FuzzRow>[];
  const make = (depth: number): FilterExpr<FuzzRow> => {
    const kind = depth === 0 ? 0 : rnd(6);
    if (kind === 1 || kind === 2)
      return {
        kind: kind === 1 ? "and" : "or",
        children: Array.from({ length: 1 + rnd(3) }, () => make(depth - 1)),
      };
    if (kind === 3) return { kind: "not", child: make(depth - 1) };
    if (kind === 4) return { kind: "id-in", ids: [String(rnd(9)), String(rnd(9))] };
    const field = fields[rnd(2)] as never;
    const op = [Operator.Eq, Operator.Neq, Operator.In, Operator.IsNull, Operator.Gt][rnd(5)]!;
    const v = () => values[rnd(values.length)];
    return op === Operator.IsNull
      ? { kind: "predicate", predicate: { field, op } }
      : {
          kind: "predicate",
          predicate: { field, op, value: op === Operator.In ? [v(), v()] : v() },
        };
  };
  const seen = new Map<string, { rows: string; filter: FilterExpr<FuzzRow> }>();
  let shared = 0;
  const context = {
    columns: cols,
    capabilities: defaultInMemoryCapabilities(),
    getRowId: (r: FuzzRow) => r.id,
  };
  for (let i = 0; i < 20000; i += 1) {
    const filter = make(3);
    const key = canonicalFilterKey(filter);
    if (!key.ok) continue;
    const got = data.map((r) => (evaluateFilter(filter, r, context) ? 1 : 0)).join("");
    const before = seen.get(key.value);
    if (before) {
      shared += 1;
      expect(got, `${key.value}\n${JSON.stringify([before.filter, filter])}`).toBe(before.rows);
    } else seen.set(key.value, { rows: got, filter });
  }
  expect(shared).toBeGreaterThan(1000);
});
