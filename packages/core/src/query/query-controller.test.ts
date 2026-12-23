import { describe, expect, it } from "vitest";
import { ok } from "../adapter/errors";
import type { FilterExpr } from "../adapter/query";
import { createDiagnostics } from "../diagnostics/diagnostics";
import type { DevWarning, FetchReason } from "../diagnostics/fetch-reason";
import { Operator } from "../filtering/operators";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { createGridEventChannels } from "../grid/internal/events";
import type { GridContext, QueryCommit } from "../grid/internal/seams";
import { createTaskScope } from "../grid/internal/task-scope";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import type { ColumnValuesModule } from "../values/column-values";
import { createQueryController } from "./query-controller";

interface Row {
  id: string;
  amount: number;
  region: string;
}

const eu: FilterExpr<Row> = {
  kind: "predicate",
  predicate: { field: "region", op: Operator.Eq, value: "EU" },
};

const setup = (filterDebounceMs = 150) => {
  const scheduler = createManualScheduler();
  const adapter = new InMemoryAdapter<Row>({
    rows: [],
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "region", field: "region", type: "string" },
    ],
    getRowId: (r) => r.id,
  });
  const diagnostics = createDiagnostics();
  const warnings: DevWarning[] = [];
  diagnostics.api.subscribeWarnings((w) => warnings.push(w));
  const ctx: GridContext<Row> = {
    adapter: () => adapter,
    capabilities: () => adapter.capabilities,
    schema: () => adapter.columns,
    getRowId: (r) => r.id,
    scheduler,
    diagnostics,
    events: createGridEventChannels<Row>(),
    isLive: () => true,
    named: () => undefined,
  };
  const columns = {
    columns: () => [],
    byId: (id: string) => (["amount", "region"].includes(id) ? {} : undefined),
    columnsState: () => ({ order: [], widths: {}, hidden: [], pinned: {} }),
    normalizeFor: () => ok([]),
  } as unknown as ColumnValuesModule<Row>;
  const reasons: FetchReason[] = [];
  let demands = 0;
  const commits: QueryCommit[] = [];
  const resets: string[] = [];
  let publishes = 0;
  let groupByChanges = 0;
  const query = createQueryController<Row>({
    ctx,
    columns,
    tasks: createTaskScope(scheduler),
    initialState: undefined,
    filterDebounceMs,
    store: {
      update: (updater) => {
        updater({} as GridSnapshot<Row>);
        publishes += 1;
      },
    },
    fetch: { noteReason: (r) => void reasons.push(r), demand: () => void (demands += 1) },
    selection: { onQueryCommitted: (c) => void commits.push(c) },
    groupTree: { onGroupByChanged: () => void (groupByChanges += 1) },
    resetForQuery: (key) => void resets.push(key),
    isDestroyed: () => false,
  });
  return {
    query,
    scheduler,
    warnings,
    reasons,
    commits,
    resets,
    demands: () => demands,
    publishes: () => publishes,
    groupByChanges: () => groupByChanges,
    events: ctx.events,
  };
};

/** A debounced change waits to commit. */
const hasPending = (query: ReturnType<typeof setup>["query"]): boolean =>
  query.desired() !== query.committed();

describe("query controller (P1 b2)", () => {
  it("API filter setters commit immediately (§6.4(b)); only { debounce: true } waits", () => {
    const t = setup();
    expect(t.query.api.setFilter(eu).ok).toBe(true);
    expect(hasPending(t.query)).toBe(false);
    expect(t.query.committed().filter).toEqual(eu);
    expect(t.reasons).toEqual([{ kind: "query-changed", facets: ["filter"] }]);
    expect(t.query.api.clearAllColumnFilters({ debounce: true }).ok).toBe(true);
    expect(t.query.api.setFilter(undefined, { debounce: true }).ok).toBe(true);
    expect(hasPending(t.query)).toBe(true);
    expect(t.query.committed().filter).toEqual(eu);
    // getEffectiveFilter flushes the pending change.
    expect(t.query.api.getEffectiveFilter()).toBeUndefined();
    expect(hasPending(t.query)).toBe(false);
    expect(t.demands()).toBe(2);
  });

  it("a debounced change updates desired() only; the debounce commits it", () => {
    const t = setup();
    const before = t.query.rowKey();
    expect(t.query.api.setFilter(eu, { debounce: true }).ok).toBe(true);
    expect(t.query.desired().filter).toEqual(eu);
    expect(t.query.committed().filter).toBeUndefined();
    expect(t.query.rowKey()).toBe(before);
    expect(hasPending(t.query)).toBe(true);
    expect(t.demands()).toBe(0);
    // getState sees the pending value; subscribers were notified once.
    expect(t.query.programmaticFilter()).toEqual(eu);
    expect(t.publishes()).toBe(1);
    t.scheduler.advance(150);
    expect(t.query.committed().filter).toEqual(eu);
    expect(t.query.rowKey()).not.toBe(before);
    expect(t.reasons).toEqual([{ kind: "query-changed", facets: ["filter"] }]);
    expect(t.demands()).toBe(1);
    expect(t.resets).toEqual([t.query.rowKey()]);
    expect(t.commits).toHaveLength(1);
    expect(t.commits[0]?.filterChanged).toBe(true);
  });

  it("an immediate change commits every pending facet at once", () => {
    const t = setup();
    t.query.api.setFilter(eu, { debounce: true });
    t.query.api.setSort([{ field: "amount", direction: "desc" }]);
    expect(hasPending(t.query)).toBe(false);
    expect(t.query.committed().filter).toEqual(eu);
    expect(t.reasons).toEqual([{ kind: "query-changed", facets: ["filter", "sort"] }]);
    expect(t.demands()).toBe(1);
    // The debounce timer was cancelled by the commit.
    t.scheduler.advance(1_000);
    expect(t.demands()).toBe(1);
  });

  it("flush() commits a pending change", () => {
    const t = setup();
    t.query.api.setFilter(eu, { debounce: true });
    expect(hasPending(t.query)).toBe(true);
    t.query.flush();
    expect(t.query.committed().filter).toEqual(eu);
    expect(t.demands()).toBe(1);
    t.query.flush();
    expect(t.demands()).toBe(1);
  });

  it("a canonically equal change commits silently, fetches nothing and warns", () => {
    const t = setup(0);
    t.query.api.setSort([{ field: "amount", direction: "asc" }]);
    expect(t.demands()).toBe(1);
    t.query.api.setSort([{ field: "amount", direction: "asc", nulls: "last" }]);
    expect(t.demands()).toBe(1);
    expect(t.warnings.map((w) => w.kind)).toEqual(["no-op-query-change"]);
    // Re-pushing the very same reference is not a caller expecting a fetch: no warning.
    const sort = t.query.committed().sort;
    t.query.api.setSort(sort);
    expect(t.warnings).toHaveLength(1);
  });

  it("typing and deleting within the debounce commits nothing", () => {
    const t = setup();
    t.query.api.setFilter(eu, { debounce: true });
    t.query.api.setFilter(undefined, { debounce: true });
    t.scheduler.advance(150);
    expect(t.demands()).toBe(0);
    expect(t.warnings).toEqual([]);
  });

  it("aggregations are not part of a flat grid's row key", () => {
    const t = setup();
    const key = t.query.rowKey();
    t.query.api.setAggregations([{ function: "sum", field: "amount", as: "total" }]);
    expect(t.query.rowKey()).toBe(key);
    expect(t.demands()).toBe(0);
    expect(t.query.committed().aggregations).toHaveLength(1);
    expect(t.warnings).toEqual([]);
  });

  it("assign replaces the whole state silently and cancels a pending debounce", () => {
    const t = setup();
    t.query.api.setFilter(eu, { debounce: true });
    const result = t.query.assign({
      programmaticFilter: undefined,
      columnFilters: undefined,
      surface: undefined,
      key: "by-amount",
      names: new Map(),
      viewQuery: { sort: [{ field: "amount", direction: "desc" }] },
    });
    expect(result.facets).toEqual(["sort"]);
    expect(result.prevKey).not.toBe(result.nextKey);
    expect(hasPending(t.query)).toBe(false);
    t.scheduler.advance(150);
    expect(t.demands()).toBe(0);
    expect(t.query.toQuery({ kind: "offset", offset: 0, limit: 10 })).toEqual({
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [{ field: "amount", direction: "desc" }],
    });
  });
  // DV-P1 review finding 3: the facets and the change events match the canonical key.
  it("sort nulls, group direction and aggregation by changes emit their facet and event", () => {
    const t = setup(0);
    const events: string[] = [];
    t.events.sortChange.observable.subscribe(() => void events.push("sort"));
    t.events.groupByChange.observable.subscribe(() => void events.push("groupBy"));
    t.events.aggregationsChange.observable.subscribe(() => void events.push("aggregations"));
    t.query.api.setSort([{ field: "amount", direction: "asc" }]);
    t.query.api.setGroupBy([{ field: "region" }]);
    t.query.api.setAggregations([{ function: "sum", field: "amount", as: "total", by: "region" }]);
    t.reasons.length = 0;
    events.length = 0;
    const groupByChanges = t.groupByChanges();

    t.query.api.setSort([{ field: "amount", direction: "asc", nulls: "first" }]);
    t.query.api.setGroupBy([{ field: "region", direction: "desc" }]);
    t.query.api.setAggregations([
      { function: "sum", field: "amount", as: "total", by: ["region", "amount"] },
    ]);
    expect(t.reasons).toEqual([
      { kind: "query-changed", facets: ["sort"] },
      { kind: "query-changed", facets: ["groupBy"] },
      { kind: "query-changed", facets: ["aggregations"] },
    ]);
    expect(events).toEqual(["sort", "groupBy", "aggregations"]);
    expect(t.groupByChanges()).toBe(groupByChanges + 1);

    // A canonically equal value (a fresh object) emits nothing.
    t.reasons.length = 0;
    events.length = 0;
    t.query.api.setGroupBy([{ field: "region", direction: "desc" }]);
    t.query.api.setAggregations([
      { function: "sum", field: "amount", as: "total", by: ["region", "amount"] },
    ]);
    expect(t.reasons).toEqual([]);
    expect(events).toEqual([]);
  });
});
