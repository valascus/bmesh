import { Operator, type ColumnDef } from "@hbfs-grid/core";
import { describe, expect, it, vi } from "vitest";
import { createRestAdapter } from "./create-rest-adapter";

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
});
