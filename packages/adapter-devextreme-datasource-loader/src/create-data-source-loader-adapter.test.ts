import { type ColumnDef, ok, Operator } from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";
import {
  createDataSourceLoaderAdapter,
  type DataSourceLoaderAdapterConfig,
} from "./create-data-source-loader-adapter";
import { createHttpDataSourceLoaderStore } from "./http-store";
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

  describe("search and params", () => {
    const range = { kind: "offset", offset: 0, limit: 10 } as const;
    const search = { text: "acme", fields: ["status"], mode: "contains" } as const;
    const params = { viewMode: 2 };
    const setup = (config: Partial<DataSourceLoaderAdapterConfig<Row>> = {}) => {
      const store = stubStore(() => ({ data: [] }));
      return { store, adapter: createDataSourceLoaderAdapter<Row>({ store, columns, ...config }) };
    };

    it.each([
      ["a search", { search }],
      ["params", { params }],
    ])("INV-5 refuses %s that nobody maps, before the request", async (_name, part) => {
      const { adapter, store } = setup({ capabilities: { search: { fields: "any" } } });
      // The grid then sends a search as a filter (INV-23).
      expect(adapter.capabilities.search).toBeUndefined();
      expect(await adapter.getRows({ range, ...part })).toMatchObject({
        ok: false,
        error: { kind: "validation" },
      });
      expect(store.calls).toEqual([]);
      expect((await adapter.getRows({ range, params: {} })).ok).toBe(true);
    });

    it("adds to the load options what the app makes of them", async () => {
      const { adapter, store } = setup({
        capabilities: { search: { fields: "any" } },
        encodeSearch: ({ text, fields }) => ({ searchValue: text, searchExpr: fields }),
        encodeParams: ({ viewMode }) => ({ userData: { viewMode: viewMode! } }),
      });
      expect(adapter.capabilities.search).toEqual({ fields: "any" });
      expect((await adapter.getRows({ range, search, params })).ok).toBe(true);
      expect(store.calls[0]).toMatchObject({
        skip: 0,
        take: 10,
        searchValue: "acme",
        searchExpr: ["status"],
        userData: { viewMode: 2 },
      });
    });

    it("INV-5 refuses an addition that would take the place of a part of the query", async () => {
      const { adapter, store } = setup({ encodeParams: () => ({ take: 5 }) });
      expect(await adapter.getRows({ range, params })).toMatchObject({
        ok: false,
        error: { kind: "validation" },
      });
      expect(store.calls).toEqual([]);
    });
  });

  describe("a request that ends early", () => {
    const range = { kind: "offset", offset: 0, limit: 10 } as const;
    const hangs = (signal: AbortSignal | undefined): Promise<never> =>
      new Promise((_, reject) => {
        const end = () => reject(signal!.reason as Error);
        // As a browser does: what is aborted already ends at once.
        if (signal!.aborted) end();
        signal!.addEventListener("abort", end, { once: true });
      });
    const timeout = { ok: false, error: { kind: "timeout", retryable: true } };

    it("INV-14 a timeout is an error of its own that can be retried", async () => {
      const store: DataSourceLoaderStore = { load: (_, ctx) => hangs(ctx?.signal) };
      const adapter = createDataSourceLoaderAdapter<Row>({ store, columns, timeoutMs: 10 });
      expect(await adapter.getRows({ range })).toMatchObject(timeout);
    });

    it("INV-14 so is the timeout of the HTTP store", async () => {
      const store = createHttpDataSourceLoaderStore({
        url: "http://api/load",
        timeoutMs: 10,
        fetch: ((request: Request) => hangs(request.signal)) as typeof globalThis.fetch,
      });
      const adapter = createDataSourceLoaderAdapter<Row>({ store, columns });
      expect(await adapter.getRows({ range })).toMatchObject(timeout);
    });

    // 30 ms are longer than the timeout: the signal is aborted before anybody reads the body.
    it.each([0, 30])(
      "keeps the status of an error whose body does not come in time (%i ms)",
      async (wait) => {
        const store = createHttpDataSourceLoaderStore({
          url: "http://api/load",
          fetch: (async (request: Request) => {
            await new Promise((resolve) => setTimeout(resolve, wait));
            const response = new Response("{", { status: 401 });
            response.json = () => hangs(request.signal);
            return response;
          }) as typeof globalThis.fetch,
        });
        const adapter = createDataSourceLoaderAdapter<Row>({ store, columns, timeoutMs: 10 });
        expect(await adapter.getRows({ range })).toMatchObject({
          ok: false,
          error: { kind: "auth", status: 401 },
        });
      },
    );

    it("INV-14 an abort of the caller stays an abort", async () => {
      const store: DataSourceLoaderStore = { load: (_, ctx) => hangs(ctx?.signal) };
      const adapter = createDataSourceLoaderAdapter<Row>({ store, columns, timeoutMs: 1000 });
      const controller = new AbortController();
      const result = adapter.getRows({ range }, { signal: controller.signal });
      controller.abort();
      expect(await result).toMatchObject({ ok: false, error: { kind: "aborted" } });
    });
  });

  it.each([
    [400, "validation"],
    [401, "auth"],
    [403, "forbidden"],
    [404, "not-found"],
    [500, "network"],
  ])("tells an answer with the status %i apart: %s", async (status, kind) => {
    const store = createHttpDataSourceLoaderStore({
      url: "http://api/load",
      fetch: async () => new Response("{}", { status }),
    });
    const adapter = createDataSourceLoaderAdapter<Row>({ store, columns });
    // The status says that a server refused, and not the adapter.
    expect(
      await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } }),
    ).toMatchObject({ ok: false, error: { kind, status } });
  });

  it.each([
    ["an answer", () => new Response(JSON.stringify({ data: [] }))],
    ["a refusal", () => new Response("{}", { status: 403 })],
    ["an answer that is no JSON", () => new Response("no")],
    ["a failure", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("INV-13 leaves no timer behind after %s", async (_name, answer) => {
    vi.useFakeTimers();
    try {
      const store = createHttpDataSourceLoaderStore({
        url: "http://api/load",
        timeoutMs: 60_000,
        fetch: async () => answer(),
      });
      const adapter = createDataSourceLoaderAdapter<Row>({ store, columns, timeoutMs: 60_000 });
      await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("INV-5 the sums over all rows of a grouped query arrive, or are refused", async () => {
    // What a DataSourceLoader answers: the summary of all rows only for a `totalSummary`.
    const store = stubStore(({ totalSummary }) => ({
      data: [{ key: "break", count: 2, items: null, summary: [50] }],
      totalCount: 2,
      groupCount: 1,
      ...(totalSummary ? { summary: [50] } : {}),
    }));
    const adapter = createDataSourceLoaderAdapter<Row>({
      store,
      columns,
      capabilities: {
        grouping: { enabled: true },
        aggregations: { enabled: true, functions: ["sum"] },
      },
    });
    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ field: "amount", function: "sum", as: "total" }],
    });
    // The in-memory and the REST adapter have them beside the groups.
    expect(result).toMatchObject({ ok: true, value: { aggregates: { total: 50 } } });
  });

  it("INV-23 does not claim where nulls go, unless the app knows its server", () => {
    const nullsOf = (sorting?: { enabled: true; nulls?: "last" }) =>
      createDataSourceLoaderAdapter<Row>({
        store: stubStore(() => ({ data: [] })),
        columns,
        ...(sorting ? { capabilities: { sorting } } : {}),
      }).capabilities.sorting.nulls;
    expect(nullsOf()).toBe("db-default");
    expect(nullsOf({ enabled: true })).toBe("db-default");
    expect(nullsOf({ enabled: true, nulls: "last" })).toBe("last");
  });

  it.each([null, [], { items: [] }])("says that %j is no LoadResult", async (answer) => {
    const store: DataSourceLoaderStore = { load: async () => answer as never };
    const adapter = createDataSourceLoaderAdapter<Row>({ store, columns });
    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result).toMatchObject({ ok: false, error: { kind: "adapter" } });
  });

  it("says that an answer is no JSON, which another try does not change", async () => {
    // The page of a proxy or a login, with status 200.
    const store = createHttpDataSourceLoaderStore({
      url: "http://api/load",
      fetch: async () => new Response("<html>Sign in</html>"),
    });
    const adapter = createDataSourceLoaderAdapter<Row>({ store, columns });
    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result).toMatchObject({ ok: false, error: { kind: "adapter" } });
    expect(!result.ok && result.error.retryable).not.toBe(true);
  });
});

describe("createDataSourceLoaderAdapter says what the contract has", () => {
  const row = (id: string): Row => ({ id, status: "open", amount: 1 });
  const paging = (all: readonly Row[]) =>
    stubStore((options) => ({
      data: all.slice(options.skip, (options.skip ?? 0) + (options.take ?? all.length)),
      totalCount: all.length,
    }));

  it("gives the cursors of a cursor page, so that the next one can be read", async () => {
    const adapter = createDataSourceLoaderAdapter<Row>({
      store: paging(["1", "2", "3"].map(row)),
      columns,
      capabilities: { pagination: "cursor" },
    });
    const read = async (cursor?: string) => {
      const result = await adapter.getRows({
        range: { kind: "cursor", direction: "next", limit: 2, ...(cursor && { cursor }) },
      });
      if (!result.ok || result.value.kind !== "flat") throw new Error("no page");
      const { rows, nextCursor, prevCursor } = result.value;
      return { ids: rows.map(({ id }) => id), nextCursor, prevCursor };
    };
    const first = await read();
    expect(first).toMatchObject({ ids: ["1", "2"], prevCursor: undefined });
    const second = await read(first.nextCursor);
    expect(second).toMatchObject({ ids: ["3"], nextCursor: undefined });
    expect(second.prevCursor).toBeDefined();
  });

  it("goes on after a full page when the server does not count, and stops at an empty one", async () => {
    const store = stubStore((options) => ({
      data: (options.skip ?? 0) === 0 ? [row("1"), row("2")] : [],
    }));
    const adapter = createDataSourceLoaderAdapter<Row>({
      store,
      columns,
      capabilities: { pagination: "cursor" },
    });
    const first = await adapter.getRows({ range: { kind: "cursor", direction: "next", limit: 2 } });
    const cursor = first.ok ? first.value.nextCursor : undefined;
    expect(cursor).toBeDefined();
    const second = await adapter.getRows({
      range: { kind: "cursor", direction: "next", limit: 2, cursor: cursor! },
    });
    expect(second.ok && second.value.nextCursor).toBeUndefined();
  });

  it("maps the pinned rows of an answer", async () => {
    const adapter = createDataSourceLoaderAdapter<Row>({
      store: stubStore(() => ({
        data: [row("2")],
        pinnedTop: [row("1")],
        pinnedBottom: [row("3")],
      })),
      columns,
      capabilities: { pinnedRows: true },
    });
    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok && result.value).toMatchObject({
      pinnedTop: [row("1")],
      pinnedBottom: [row("3")],
    });
  });

  it("speaks the filter dialect of the server", async () => {
    const store = paging([]);
    const adapter = createDataSourceLoaderAdapter<Row>({
      store,
      columns,
      capabilities: { filtering: { enabled: true, operators: [Operator.Eq, Operator.In] } },
      filterDialect: { operators: { [Operator.Eq]: "==", [Operator.In]: "anyof" } },
    });
    expect(adapter.capabilities.filtering.operators).toEqual([Operator.Eq, Operator.In]);
    await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.In, value: ["open"] },
      },
    });
    expect(store.calls[0]?.filter).toEqual(["status", "anyof", ["open"]]);
  });

  it("takes the other members of the contract in its config", () => {
    const adapter = createDataSourceLoaderAdapter<Row>({
      store: paging([]),
      columns,
      sourceId: "orders",
      exportRows: async () => ok({ kind: "job", status: "queued" }),
    });
    expect(adapter.sourceId).toBe("orders");
    expect(adapter.exportRows).toBeDefined();
    expect(adapter.getRowIds).toBeUndefined();
  });
});
