import {
  createGrid,
  ok,
  Operator,
  querySurface,
  viewState,
  type ColumnDef,
  type Query,
} from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";
import { createRestAdapter, type RestAdapterConfig } from "./create-rest-adapter";
import { flattenFilterParams, planRequest } from "./request-plan";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [
  { id: "status", field: "status", type: "string" },
  { id: "amount", field: "amount", type: "number" },
];

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("createRestAdapter", () => {
  it("GETs a simple offset query and maps the flat response", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ rows: [{ id: "1", status: "break", amount: 30 }], totalCount: 1 }),
    );
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      capabilities: { sorting: { enabled: true }, totalCount: "exact" },
      fetch: fetchImpl,
    });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "flat") {
      expect(result.value.rows).toEqual([{ id: "1", status: "break", amount: 30 }]);
      expect(result.value.totalCount).toBe(1);
    }
    const request = fetchImpl.mock.calls[0]?.[0];
    expect(request).toBeInstanceOf(Request);
    if (request instanceof Request) expect(request.method).toBe("GET");
  });

  it("POSTs a JSON body when a filter is present", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ rows: [], totalCount: 0 }),
    );
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      capabilities: { filtering: { enabled: true, operators: [Operator.Eq] } },
      fetch: fetchImpl,
    });

    await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
    });

    const request = fetchImpl.mock.calls[0]?.[0];
    expect(request).toBeInstanceOf(Request);
    if (request instanceof Request) expect(request.method).toBe("POST");
  });

  it("applies resolved headers to a filtered query", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ rows: [], totalCount: 0 }),
    );
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      capabilities: { filtering: { enabled: true, operators: [Operator.Eq] } },
      headers: () => ({ authorization: "Bearer t" }),
      fetch: fetchImpl,
    });

    await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: Operator.Eq, value: "break" },
      },
    });

    const request = fetchImpl.mock.calls[0]?.[0];
    expect(request).toBeInstanceOf(Request);
    if (request instanceof Request) {
      expect(request.method).toBe("POST");
      expect(request.headers.get("authorization")).toBe("Bearer t");
    }
  });

  it("maps a non-OK HTTP status to a typed GridError", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "bad" }, 400));
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      fetch: fetchImpl,
    });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });

  it("maps a 2xx with a non-JSON body to a typed GridError instead of throwing", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("not json", { status: 200, headers: { "content-type": "text/plain" } }),
    );
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      fetch: fetchImpl,
    });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(["network", "adapter"]).toContain(result.error.kind);
      expect(result.error.message).toContain("JSON");
    }
  });

  it("maps a 2xx with an empty body to a typed GridError instead of throwing", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 200 }));
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      fetch: fetchImpl,
    });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(["network", "adapter"]).toContain(result.error.kind);
  });

  it("maps a thrown fetch to a network error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("boom");
    });
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      fetch: fetchImpl,
    });
    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("network");
  });

  it("reconstructs grouped responses through the kit", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        groups: [{ field: "status", key: "break", rowCount: 2, aggregations: { sum: 50 } }],
        totalCount: 2,
        groupCount: 1,
      }),
    );
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      capabilities: {
        grouping: { enabled: true },
        aggregations: { enabled: true, functions: ["sum"] },
        totalCount: "exact",
      },
      fetch: fetchImpl,
    });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "sum" }],
    });
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "grouped") {
      expect(result.value.groups[0]).toMatchObject({
        key: "break",
        rowCount: 2,
        aggregations: { sum: 50 },
        level: 0,
      });
      expect(result.value.totalCount).toBe(2);
      expect(result.value.groupCount).toBe(1);
    }
  });

  it("short-circuits an already-aborted signal", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) => jsonResponse({ rows: [] }));
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      fetch: fetchImpl,
    });
    const controller = new AbortController();
    controller.abort();

    const result = await adapter.getRows(
      { range: { kind: "offset", offset: 0, limit: 10 } },
      { signal: controller.signal },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  describe("search and params", () => {
    const range = { kind: "offset", offset: 0, limit: 10 } as const;
    const search = { text: "acme", fields: ["status"], mode: "contains" } as const;
    const setup = (config: Partial<RestAdapterConfig<Row>> = {}) => {
      const fetchImpl = vi.fn(async (_input: RequestInfo | URL) => jsonResponse({ rows: [] }));
      const adapter = createRestAdapter<Row>({
        url: "http://api/rest/rows",
        columns,
        fetch: fetchImpl,
        ...config,
      });
      const body = async (): Promise<unknown> =>
        (fetchImpl.mock.calls[0]?.[0] as Request | undefined)?.clone().json();
      return { adapter, fetchImpl, body };
    };

    it("INV-5 refuses params that nobody maps, before the request", async () => {
      const { adapter, fetchImpl } = setup();
      const result = await adapter.getRows({ range, params: { viewMode: 2 } });
      expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
      expect(!result.ok && result.error.message).toContain("encodeParams");
      expect(fetchImpl).not.toHaveBeenCalled();
      expect((await adapter.getRows({ range, params: {} })).ok).toBe(true);
    });

    it("INV-5 refuses a search that the capabilities do not name, before the request", async () => {
      const { adapter, fetchImpl } = setup();
      expect(adapter.capabilities.search).toBeUndefined();
      const result = await adapter.getRows({ range, search });
      expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("sends a declared search as it is, or as the app maps it", async () => {
      const capabilities = { search: { fields: "any" } } as const;
      const plain = setup({ capabilities });
      expect(plain.adapter.capabilities.search).toEqual({ fields: "any" });
      await plain.adapter.getRows({ range, search });
      expect(await plain.body()).toEqual({ skip: 0, take: 10, search });
      const mapped = setup({ capabilities, encodeSearch: ({ text }) => text });
      await mapped.adapter.getRows({ range, search });
      expect(await mapped.body()).toEqual({ skip: 0, take: 10, search: "acme" });
    });

    it("sends the params as the app maps them", async () => {
      const { adapter, body } = setup({ encodeParams: ({ viewMode }) => ({ mode: viewMode }) });
      await adapter.getRows({ range, params: { viewMode: 2 } });
      expect(await body()).toEqual({ skip: 0, take: 10, params: { mode: 2 } });
    });

    it("leaves both to a planRequest of the app", async () => {
      const seen = vi.fn(() => ({ method: "GET", url: "http://api/own" }) as const);
      const { adapter } = setup({ planRequest: seen });
      const query = { range, search, params: { viewMode: 2 } };
      expect((await adapter.getRows(query)).ok).toBe(true);
      expect(seen).toHaveBeenCalledWith(query, expect.anything());
    });

    it("the search of a grid reaches the server only when it is declared", async () => {
      const { adapter, body } = setup({ capabilities: { search: { fields: "any" } } });
      const grid = createGrid<Row>({
        adapter,
        getRowId: (row) => row.id,
        querySurface: querySurface(),
      });
      expect(grid.setSearch("acme").ok).toBe(true);
      grid.flushQuery();
      grid.start();
      await vi.waitFor(async () =>
        expect(await body()).toMatchObject({ search: { text: "acme", fields: ["status"] } }),
      );
      grid.destroy();
      const none = createGrid<Row>({
        adapter: setup().adapter,
        getRowId: (row) => row.id,
        querySurface: querySurface(),
      });
      expect(none.setSearch("acme").ok).toBe(false);
      none.destroy();
    });
  });

  describe("INV-5 nothing of a query gets lost", () => {
    const range = { kind: "offset", offset: 0, limit: 10 } as const;
    const setup = (
      config: Partial<RestAdapterConfig<Row>> = {},
      answer: unknown = { rows: [] },
    ) => {
      const fetchImpl = vi.fn(async (_input: RequestInfo | URL) => jsonResponse(answer));
      const adapter = createRestAdapter<Row>({
        url: "http://api/rest/rows",
        columns,
        fetch: fetchImpl,
        ...config,
      });
      return { adapter, fetchImpl };
    };
    const two = [
      { field: "status", direction: "asc" },
      { field: "amount", direction: "desc" },
    ] as const;
    const byStatus = [{ function: "sum", field: "amount", as: "sum", by: "status" }] as const;

    it.each<[string, Partial<Query<Row>>, Partial<RestAdapterConfig<Row>>]>([
      ["a second sort", { sort: two }, {}],
      [
        "nulls first",
        { sort: [{ field: "amount", direction: "asc", nulls: "first" }] },
        { capabilities: { sorting: { enabled: true, nulls: "db-default" } } },
      ],
      ["sums by a dimension", { aggregations: byStatus }, {}],
      [
        "computed columns",
        { computedColumns: [{ id: "x", expression: "1", dataType: "number" }] },
        {},
      ],
      [
        "a filter that the app cannot flatten",
        { filter: { kind: "not", child: { kind: "false" } } },
        {
          planRequest: ({ filter }) => ({
            method: "GET",
            url: `http://api/?${new URLSearchParams(flattenFilterParams(filter!)).toString()}`,
          }),
        },
      ],
    ])("refuses %s that the adapter cannot send", async (_name, part, config) => {
      const { adapter, fetchImpl } = setup(config);
      expect(await adapter.getRows({ range, ...part })).toMatchObject({
        ok: false,
        error: { kind: "validation" },
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("sends each of them when the capabilities say so", async () => {
      const { adapter, fetchImpl } = setup({
        capabilities: {
          sorting: { enabled: true, multi: true },
          aggregations: { enabled: true, functions: ["sum"], byDimension: true },
          computedColumns: true,
        },
      });
      const parts: Partial<Query<Row>> = {
        sort: [{ ...two[0], nulls: "first" }, two[1]],
        aggregations: byStatus,
        computedColumns: [{ id: "x", expression: "1", dataType: "number" }],
      };
      expect((await adapter.getRows({ range, ...parts })).ok).toBe(true);
      const request = fetchImpl.mock.calls[0]?.[0] as Request;
      expect(await request.json()).toEqual({ skip: 0, take: 10, ...parts });
    });

    it("gives the sums over all rows that the server answered", async () => {
      const { adapter } = setup({}, { rows: [], aggregates: { sum: "12.50" } });
      const result = await adapter.getRows({
        range,
        aggregations: [{ function: "sum", field: "amount", as: "sum" }],
      });
      expect(result).toMatchObject({ ok: true, value: { aggregates: { sum: "12.50" } } });
    });
  });

  describe("timeoutMs", () => {
    const range = { kind: "offset", offset: 0, limit: 10 } as const;
    const until = (signal: AbortSignal): Promise<never> =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
      });
    const setup = (fetchImpl: (input: RequestInfo | URL) => Promise<Response>) =>
      createRestAdapter<Row>({
        url: "http://api/rest/rows",
        columns,
        timeoutMs: 10,
        fetch: fetchImpl as typeof globalThis.fetch,
      });

    it("INV-14 is an error of its own that can be retried", async () => {
      const adapter = setup((input) => until((input as Request).signal));
      expect(await adapter.getRows({ range })).toMatchObject({
        ok: false,
        error: { kind: "timeout", retryable: true },
      });
    });

    it("INV-14 also while the body of an answer is read", async () => {
      const adapter = setup(async (input) => {
        const response = new Response("{");
        response.json = () => until((input as Request).signal);
        return response;
      });
      expect(await adapter.getRows({ range })).toMatchObject({
        ok: false,
        error: { kind: "timeout", retryable: true },
      });
    });

    it("INV-14 an abort of the caller stays an abort", async () => {
      const controller = new AbortController();
      const adapter = setup((input) => until((input as Request).signal));
      const result = adapter.getRows({ range }, { signal: controller.signal });
      controller.abort();
      expect(await result).toMatchObject({ ok: false, error: { kind: "aborted" } });
    });

    it("a request that fails by itself is a network error", async () => {
      const adapter = setup(() => Promise.reject(new TypeError("Failed to fetch")));
      expect(await adapter.getRows({ range })).toMatchObject({
        ok: false,
        error: { kind: "network" },
      });
    });
  });

  it.each([
    [400, "validation"],
    [401, "auth"],
    [403, "forbidden"],
    [404, "not-found"],
    [500, "network"],
  ])("tells an answer with the status %i apart: %s", async (status, kind) => {
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      fetch: async () => jsonResponse({}, status),
    });
    // The status says that a server refused, and not the adapter.
    expect(
      await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } }),
    ).toMatchObject({ ok: false, error: { kind, status } });
  });

  it.each([
    ["an answer", () => jsonResponse({ rows: [] })],
    ["a refusal", () => jsonResponse({}, 403)],
    ["an answer that is no JSON", () => new Response("no")],
    ["a failure", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("INV-13 leaves no timer behind after %s", async (_name, answer) => {
    vi.useFakeTimers();
    try {
      const adapter = createRestAdapter<Row>({
        url: "http://api/rest/rows",
        columns,
        timeoutMs: 60_000,
        fetch: async () => answer(),
      });
      await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["applyState", "a saved view"])(
    "INV-23 %s with two sorts does not end in an error where the adapter takes one",
    async (way) => {
      const saved = {
        version: 1,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: [
          { columnId: "status", direction: "asc" },
          { columnId: "amount", direction: "desc" },
        ],
        groupBy: [],
        filters: {},
      };
      const grid = createGrid<Row>({
        adapter: createRestAdapter<Row>({
          url: "http://api/rest/rows",
          columns,
          capabilities: { sorting: { enabled: true }, totalCount: "exact" },
          fetch: async () =>
            jsonResponse({ rows: [{ id: "1", status: "open", amount: 1 }], totalCount: 1 }),
        }),
        getRowId: (row) => row.id,
        initialViewport: { containerHeight: 300, rowHeight: 30 },
        viewState: viewState(),
      });
      /** The error beside the rows of before, or in place of all rows. */
      const settled = () =>
        vi.waitFor(() => {
          const { queryState } = grid.getSnapshot();
          const error = "error" in queryState ? queryState.error : undefined;
          const failure = error ?? ("blockError" in queryState ? queryState.blockError : undefined);
          expect(queryState.kind === "success" || failure !== undefined).toBe(true);
          return failure?.message;
        });
      grid.start();
      expect(await settled()).toBeUndefined();
      // The view may lose its second sort or be refused as a whole. The list must stay.
      if (way === "applyState") {
        const sort = saved.sort.map(({ columnId, direction }) => ({ field: columnId, direction }));
        grid.applyState({ sort } as Parameters<typeof grid.applyState>[0], { partial: true });
      } else grid.applyViewState(saved);
      expect(await settled()).toBeUndefined();
      grid.destroy();
    },
  );
});

describe("a planRequest that wraps the default one", () => {
  const sent = async (
    query: Parameters<ReturnType<typeof createRestAdapter<Row>>["getRows"]>[0],
  ) => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) => jsonResponse({ rows: [] }));
    const adapter = createRestAdapter<Row>({
      url: "http://api/rows",
      columns,
      fetch: fetchImpl,
      // The only way there was to send params: the default left them out.
      planRequest: (asked, ctx) => {
        const plan = planRequest(asked, ctx);
        return { ...plan, url: `${plan.url}&tenant=${String(asked.params?.["tenant"])}` };
      },
    });
    await adapter.getRows(query);
    return fetchImpl.mock.calls[0]![0] as Request;
  };

  it("stays the GET that it was when it sends the params itself", async () => {
    const request = await sent({
      range: { kind: "offset", offset: 0, limit: 10 },
      params: { tenant: "a" },
    });
    expect(`${request.method} ${request.url}`).toBe("GET http://api/rows?skip=0&take=10&tenant=a");
  });
});

describe("what ended a request", () => {
  it("keeps the status of an error whose body does not come in time", async () => {
    const adapter = createRestAdapter<Row>({
      url: "http://api/rows",
      columns,
      timeoutMs: 20,
      fetch: (async (request: Request) =>
        new Response(
          new ReadableStream({
            start: (body) =>
              request.signal.addEventListener("abort", () => body.error(request.signal.reason)),
          }),
          { status: 401 },
        )) as typeof fetch,
    });
    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result).toMatchObject({ ok: false, error: { kind: "auth", status: 401 } });
  });

  it("INV-14 is an abort when the caller ends it while the body of an error is read", async () => {
    const controller = new AbortController();
    const adapter = createRestAdapter<Row>({
      url: "http://api/rows",
      columns,
      fetch: async () => {
        const response = new Response("{", { status: 401 });
        response.json = () => {
          controller.abort();
          return Promise.reject(new DOMException("ended", "AbortError"));
        };
        return response;
      },
    });
    const range = { kind: "offset", offset: 0, limit: 10 } as const;
    expect(await adapter.getRows({ range }, { signal: controller.signal })).toMatchObject({
      ok: false,
      error: { kind: "aborted" },
    });
  });
});

describe("createRestAdapter says what the contract has", () => {
  const range = { kind: "offset", offset: 0, limit: 10 } as const;
  const answer = {
    rows: [{ id: "2", status: "open", amount: 2 }],
    pinnedTop: [{ id: "1", status: "open", amount: 1 }],
    pinnedBottom: [{ id: "3", status: "open", amount: 3 }],
  };

  it("maps the pinned rows of an answer", async () => {
    const adapter = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      capabilities: { pinnedRows: true },
      fetch: async () => jsonResponse(answer),
    });
    const result = await adapter.getRows({ range });
    expect(result.ok && result.value).toMatchObject({
      pinnedTop: answer.pinnedTop,
      pinnedBottom: answer.pinnedBottom,
    });
  });

  it("takes the other members of the contract in its config", () => {
    const plain = createRestAdapter<Row>({ url: "http://api/rest/rows", columns });
    expect(plain.exportRows).toBeUndefined();
    expect(plain.getRowIds).toBeUndefined();
    const full = createRestAdapter<Row>({
      url: "http://api/rest/rows",
      columns,
      sourceId: "orders",
      exportRows: async () => ok({ kind: "job", status: "queued" }),
      getRowIds: async () => ok([]),
      subscribe: () => () => {},
    });
    expect(full.sourceId).toBe("orders");
    expect(full.exportRows).toBeDefined();
    expect(full.getRowIds).toBeDefined();
    expect(full.subscribe).toBeDefined();
  });
});
