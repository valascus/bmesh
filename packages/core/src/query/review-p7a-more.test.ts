/** Adversarial review of P7 (a), second part: keys, lowering, shared adapters. */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import {
  createFetchHarness,
  describeReason,
  flushMicrotasks,
} from "../fetch/fetch-determinism.harness";
import { evaluateFilter } from "../filtering/evaluate-filter";
import { Operator } from "../filtering/operators";
import { createGrid } from "../grid/create-grid";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { canonicalFilterKey, canonicalQueryKey } from "./canonical-key";
import { querySurface } from "./query-surface";

type Row = Record<string, unknown> & { id: string };
const rows: Row[] = [
  { id: "a", name: "Acme", amount: "10.10" },
  { id: "b", name: "Bolt acme", amount: "0.20" },
];
const columns: ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string" },
  { id: "amount", field: "amount", type: "currency", currency: "EUR" },
];
const memory = (): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns,
    getRowId: (r) => r.id,
    computedColumns: computeColumns((c, r) =>
      c.expression === "len" ? String(r["name"]).length : `${String(r["amount"])}!`,
    ),
  });
const wrap = (inner: InMemoryAdapter<Row>, search = true): Adapter<Row> => {
  const { search: spec, ...rest } = inner.capabilities;
  return {
    capabilities: search && spec ? { ...rest, search: spec } : rest,
    columns: inner.columns,
    getRows: (q, c) => inner.getRows(q, c),
  };
};
const tag = { id: "tag", expression: "tag", dataType: "string" } as const;

describe("canonical key", () => {
  it("K1 filters with one key select the same rows (fuzz)", () => {
    let seed = 7;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    const fields = ["x", "y", "x.y", 'q"', "z z"];
    const values = [
      null,
      "",
      "1",
      1,
      0,
      "a,b",
      new Date(0),
      "1970-01-01T00:00:00.000Z",
      1.5,
      "1.50",
    ];
    const data = Array.from({ length: 60 }, (_, i) => ({
      id: String(i),
      ...Object.fromEntries(fields.map((f) => [f, values[rnd(values.length)]])),
    })) as Row[];
    const cols = fields.map((f) => ({
      id: f,
      field: f,
      type: "custom",
    })) as never as ColumnDef<Row>[];
    const make = (depth: number): FilterExpr<Row> => {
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
    const seen = new Map<string, { rows: string; filter: FilterExpr<Row> }>();
    let shared = 0;
    const context = {
      columns: cols,
      capabilities: memory().capabilities,
      getRowId: (r: Row) => r.id,
    };
    for (let i = 0; i < 40000; i += 1) {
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
    console.log("K1 keys", seen.size, "shared", shared);
  });
  it("K2 a column id with : and , cannot make two sorts one key", () => {
    const one = canonicalQueryKey<Row>({
      sort: [{ field: "a:asc:last,b", direction: "asc" }],
    } as never);
    const two = canonicalQueryKey<Row>({
      sort: [
        { field: "a", direction: "asc" },
        { field: "b", direction: "asc" },
      ],
    } as never);
    expect(one).not.toEqual(two);
  });
  it("K3 a column id with | cannot move text between facets", () => {
    const one = canonicalQueryKey<Row>({
      sort: [{ field: "a", direction: "asc" }],
      groupBy: [{ field: "b" }],
    } as never);
    const two = canonicalQueryKey<Row>({
      sort: [{ field: "a:asc:last|g=b", direction: "asc" }],
    } as never);
    console.log("K3", one, two);
    expect(one).not.toEqual(two);
  });
  it("K4 a search in other capitals is the same search: no second request", async () => {
    const h = createFetchHarness<Row>({
      adapter: wrap(memory()),
      getRowId: (r) => r.id,
      querySurface: querySurface({ searchDebounceMs: 0 }),
    });
    await h.settle();
    h.grid.setSearch("acme");
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setSearch("ACME");
    await h.settle();
    expect(h.adapter.calls.map((c) => describeReason(c.reason))).toEqual([]);
  });
  it("K5 params changed in place under a running query do not leak into its next request", async () => {
    const h = createFetchHarness<Row>({
      adapter: wrap(memory()),
      getRowId: (r) => r.id,
      querySurface: querySurface(),
    });
    await h.settle();
    const params: Record<string, number> = { mode: 1 };
    h.grid.setParams(params);
    await h.settle();
    params["mode"] = 2;
    h.grid.refresh();
    await h.settle();
    expect(h.adapter.calls.at(-1)?.query.params).toEqual({ mode: 1 });
  });
});

describe("more", () => {
  it("M1 a subscriber that reads getEffectiveFilter() does not end the debounce", async () => {
    const h = createFetchHarness<Row>({
      adapter: wrap(memory()),
      getRowId: (r) => r.id,
      querySurface: querySurface(),
    });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.subscribe(() => void h.grid.getEffectiveFilter());
    for (const text of ["a", "ac", "acm"]) {
      h.grid.setSearch(text);
      await h.advance(50);
    }
    await h.advance(300);
    expect(h.adapter.calls.map((c) => c.query.search?.text)).toEqual(["acm"]);
  });
  it("M2 a removed aggregation dimension: what the grid ends in", async () => {
    const h = createFetchHarness<Row>({
      adapter: wrap(memory()),
      getRowId: (r) => r.id,
      querySurface: querySurface({ computedColumns: [tag] }),
    });
    await h.settle();
    h.grid.setGroupBy([{ field: "name" }]);
    h.grid.setAggregations([{ function: "count", as: "n", by: "tag" }]);
    await h.settle();
    h.adapter.resetCalls();
    const removed = h.grid.setComputedColumns([]);
    await h.advance(5000);
    const s = h.grid.getSnapshot();
    console.log("M2", removed.ok, JSON.stringify(s.queryState), h.adapter.calls.length);
    expect(removed.ok).toBe(false);
  });
  it("M3 two grids on one in-memory adapter: a change reaches the computed cell of both", async () => {
    const adapter = memory();
    const make = (computed: boolean) => {
      const scheduler = createManualScheduler();
      const grid = createGrid<Row>({
        adapter,
        getRowId: (r) => r.id,
        scheduler,
        querySurface: querySurface(computed ? { computedColumns: [tag] } : {}),
      });
      return { grid, scheduler };
    };
    const first = make(true);
    const settle = async () => {
      for (let i = 0; i < 6; i += 1) {
        first.scheduler.tick();
        second?.scheduler.tick();
        await flushMicrotasks();
      }
    };
    let second: ReturnType<typeof make> | undefined;
    await settle();
    second = make(false);
    await settle();
    adapter.setData(rows.map((r) => (r.id === "a" ? { ...r, amount: "7.00" } : r)));
    await settle();
    expect([first.grid.getCellValue("a", "amount"), first.grid.getCellValue("a", "tag")]).toEqual([
      "7.00",
      "7.00!",
    ]);
  });
  it("M4 a column filter is not dropped when a computed column changes its type", async () => {
    const h = createFetchHarness<Row>({
      adapter: wrap(memory()),
      getRowId: (r) => r.id,
      querySurface: querySurface({ computedColumns: [tag] }),
    });
    await h.settle();
    h.grid.setColumnFilter("tag", { op: "contains", value: "0.20" });
    await h.settle();
    expect(h.grid.getLoadedRowIds()).toEqual(["b"]);
    const answer = h.grid.setComputedColumns([
      { id: "tag", expression: "len", dataType: "number" },
    ]);
    await h.settle();
    console.log("M4", answer.ok, h.grid.getLoadedRowIds(), h.grid.getEffectiveFilter());
    expect(answer.ok && h.grid.getEffectiveFilter() === undefined).toBe(false);
  });
  it("M5 a function that throws gives the error state, and a retry works", async () => {
    let bad = true;
    const adapter = new InMemoryAdapter<Row>({
      rows,
      columns,
      getRowId: (r) => r.id,
      computedColumns: computeColumns(() => {
        if (bad) throw new Error("boom");
        return "ok";
      }),
    });
    const h = createFetchHarness<Row>({
      adapter,
      getRowId: (r) => r.id,
      querySurface: querySurface({ computedColumns: [tag] }),
    });
    await h.advance(5000);
    console.log("M5", JSON.stringify(h.grid.getSnapshot().queryState), h.adapter.calls.length);
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    bad = false;
    h.grid.retry();
    await h.settle();
    expect(h.grid.getCellValue("a", "tag")).toBe("ok");
  });
});
