import { describe, expect, it, vi } from "vitest";
import { createHttpDataSourceLoaderStore } from "./http-store";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("createHttpDataSourceLoaderStore", () => {
  it("POSTs the loadOptions as a JSON body and returns the LoadResultObject", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ data: [{ id: "1" }], totalCount: 1 }),
    );
    const store = createHttpDataSourceLoaderStore({ url: "http://api/load", fetch: fetchImpl });

    const result = await store.load({ skip: 0, take: 10, requireTotalCount: true });
    expect(result.data).toEqual([{ id: "1" }]);
    expect(result.totalCount).toBe(1);

    const request = fetchImpl.mock.calls[0]?.[0];
    expect(request).toBeInstanceOf(Request);
    if (request instanceof Request) {
      expect(request.method).toBe("POST");
      expect(request.headers.get("content-type")).toBe("application/json");
      const body = (await request.json()) as { skip: number; take: number };
      expect(body.skip).toBe(0);
      expect(body.take).toBe(10);
    }
  });

  it("applies resolved headers", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) => jsonResponse({ data: [] }));
    const store = createHttpDataSourceLoaderStore({
      url: "http://api/load",
      fetch: fetchImpl,
      headers: () => ({ authorization: "Bearer t" }),
    });

    await store.load({ skip: 0, take: 10 });
    const request = fetchImpl.mock.calls[0]?.[0];
    if (request instanceof Request) {
      expect(request.headers.get("authorization")).toBe("Bearer t");
    }
  });

  it("throws on a non-OK HTTP status", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ error: "bad" }, 500),
    );
    const store = createHttpDataSourceLoaderStore({ url: "http://api/load", fetch: fetchImpl });
    await expect(store.load({ skip: 0, take: 10 })).rejects.toThrow();
  });
});
