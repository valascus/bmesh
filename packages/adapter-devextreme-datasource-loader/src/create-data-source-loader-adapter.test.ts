import { type ColumnDef, Operator } from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";
import { createDataSourceLoaderAdapter } from "./create-data-source-loader-adapter";
import type { DataSourceLoaderStore, LoadOptions, LoadResultObject } from "./load-options";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [
  { id: "status", field: "status", type: "enum", values: ["matched", "break"] },
  { id: "amount", field: "amount", type: "number" },
];

const stubStore = (
  load: (options: LoadOptions) => LoadResultObject,
): DataSourceLoaderStore & { calls: LoadOptions[] } => {
  const calls: LoadOptions[] = [];
  return {
    calls,
    load: async (options) => {
      calls.push(options);
      return load(options);
    },
  };
};

describe("createDataSourceLoaderAdapter", () => {
  it("translates the query to loadOptions and maps a flat result", async () => {
    const store = stubStore(() => ({
      data: [{ id: "1", status: "break", amount: 30 }],
      totalCount: 1,
    }));
    const adapter = createDataSourceLoaderAdapter<Row>({
      store,
      columns,
      capabilities: { filtering: { enabled: true, operators: [Operator.Eq] }, totalCount: "exact" },
    });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 5, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "flat") {
      expect(result.value.rows).toEqual([{ id: "1", status: "break", amount: 30 }]);
      expect(result.value.totalCount).toBe(1);
    }
    expect(store.calls[0]).toMatchObject({
      skip: 5,
      take: 10,
      filter: ["status", "=", "break"],
      requireTotalCount: true,
    });
  });

  it("maps a grouped result with groupCount and re-keyed summaries", async () => {
    const store = stubStore(() => ({
      data: [
        { key: "break", count: 2, summary: [50], items: null },
        { key: "matched", count: 1, summary: [10], items: null },
      ],
      totalCount: 3,
      groupCount: 2,
    }));
    const adapter = createDataSourceLoaderAdapter<Row>({
      store,
      columns,
      capabilities: {
        grouping: { enabled: true },
        aggregations: { enabled: true, functions: ["sum"] },
        totalCount: "exact",
      },
    });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "amountSum" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "grouped") {
      expect(result.value.totalCount).toBe(3);
      expect(result.value.groupCount).toBe(2);
      expect(result.value.groups[0]).toMatchObject({
        key: "break",
        rowCount: 2,
        aggregations: { amountSum: 50 },
      });
    }
    expect(store.calls[0]?.requireGroupCount).toBe(true);
    expect(store.calls[0]?.groupSummary).toEqual([{ selector: "amount", summaryType: "sum" }]);
  });

  it("turns a thrown store error into a network GridError", async () => {
    const store: DataSourceLoaderStore = {
      load: async () => {
        throw new Error("boom");
      },
    };
    const adapter = createDataSourceLoaderAdapter<Row>({ store, columns });
    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("network");
  });

  it("turns an unsupported filter operator into a validation GridError", async () => {
    const store = stubStore(() => ({ data: [], totalCount: 0 }));
    const adapter = createDataSourceLoaderAdapter<Row>({
      store,
      columns,
      capabilities: { filtering: { enabled: true, operators: [Operator.Eq] } },
    });
    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "amount", op: Operator.Between, value: [1, 5] },
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });

  it("short-circuits an already-aborted signal", async () => {
    const load = vi.fn();
    const store: DataSourceLoaderStore = { load };
    const adapter = createDataSourceLoaderAdapter<Row>({ store, columns });
    const controller = new AbortController();
    controller.abort();

    const result = await adapter.getRows(
      { range: { kind: "offset", offset: 0, limit: 10 } },
      { signal: controller.signal },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
    expect(load).not.toHaveBeenCalled();
  });

  it("INV-23 does not claim what the load options cannot say", () => {
    const { capabilities } = createDataSourceLoaderAdapter<Row>({
      store: stubStore(() => ({ data: [] })),
      columns,
      capabilities: {
        filtering: {
          enabled: true,
          operators: [Operator.Eq, Operator.In, Operator.IsNull, Operator.Between],
        },
        aggregations: { enabled: true, functions: ["sum"], byDimension: true },
        computedColumns: true,
      },
    });
    expect(capabilities.filtering.operators).toEqual([Operator.Eq, Operator.IsNull]);
    expect(capabilities.aggregations).toEqual({
      enabled: true,
      functions: ["sum"],
      byDimension: false,
    });
    expect(capabilities.computedColumns).toBe(false);
  });

  it("INV-5 refuses a second sort where the capabilities have none", async () => {
    const store = stubStore(() => ({ data: [] }));
    const query = {
      range: { kind: "offset", offset: 0, limit: 10 },
      sort: [
        { field: "status", direction: "asc" },
        { field: "amount", direction: "asc" },
      ],
    } as const;
    const one = createDataSourceLoaderAdapter<Row>({ store, columns });
    expect(await one.getRows(query)).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(store.calls).toEqual([]);
    const many = createDataSourceLoaderAdapter<Row>({
      store,
      columns,
      capabilities: { sorting: { enabled: true, multi: true } },
    });
    expect((await many.getRows(query)).ok).toBe(true);
    expect(store.calls[0]?.sort).toHaveLength(2);
  });

  it("gives the sums over all rows of a flat answer", async () => {
    const adapter = createDataSourceLoaderAdapter<Row>({
      store: stubStore(() => ({ data: [], summary: [50, 3] })),
      columns,
    });
    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      aggregations: [
        { function: "sum", field: "amount", as: "total" },
        { function: "count", as: "n" },
      ],
    });
    expect(result).toMatchObject({ ok: true, value: { aggregates: { total: 50, n: 3 } } });
  });
});
