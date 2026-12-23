import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridError } from "@bmesh/core";
import { mapServerHttpError } from "../http-error";
import { createFetchTransport } from "./create-fetch-transport";
import type { GridTransportRequest } from "./grid-transport";

afterEach(() => {
  vi.useRealTimers();
});

const mkReq = (over: Partial<GridTransportRequest> = {}): GridTransportRequest => ({
  url: "/x",
  method: "POST",
  signal: new AbortController().signal,
  ...over,
});

const httpFail = (status: number, body?: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), { status, body });

describe("T-AU-12 error mapping", () => {
  const cases: [number, unknown, string, boolean][] = [
    [401, undefined, "auth", false],
    [403, undefined, "forbidden", false],
    [404, undefined, "not-found", false],
    [400, undefined, "validation", false],
    [409, undefined, "adapter", false],
    [422, undefined, "validation", false],
    [408, undefined, "network", true],
    [429, undefined, "network", true],
    [500, undefined, "network", true],
    [503, undefined, "network", true],
  ];
  it.each(cases)("maps %i to %s", async (status, body, kind, retryable) => {
    const t = createFetchTransport({ execute: () => Promise.reject(httpFail(status, body)) });
    const r = await t.send(mkReq());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe(kind);
      expect(r.error.status).toBe(status);
      expect(r.error.retryable).toBe(retryable);
    }
  });

  it("maps 422 ABP body to validation with code", async () => {
    const t = createFetchTransport({
      execute: () =>
        Promise.reject(
          httpFail(422, { error: { code: "ORGANIZATION_UNIT_ACCESS_DENIED", message: "nope" } }),
        ),
    });
    const r = await t.send(mkReq());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatchObject({
        kind: "validation",
        code: "ORGANIZATION_UNIT_ACCESS_DENIED",
        message: "nope",
        status: 422,
        retryable: false,
      });
    }
    expect(mapServerHttpError(422, { error: { code: "TenantLimitReached" } }).code).toBe(
      "TenantLimitReached",
    );
  });

  it("maps non-HTTP failures to retryable network", async () => {
    const t = createFetchTransport({
      execute: () => Promise.reject(new TypeError("fetch failed")),
    });
    const r = await t.send(mkReq());
    expect(!r.ok && r.error).toMatchObject({ kind: "network", retryable: true });
    expect(!r.ok && r.error.status).toBeUndefined();
  });

  it("distinguishes timeout from caller abort and never throws", async () => {
    vi.useFakeTimers();
    const hang = (_: GridTransportRequest, s: AbortSignal) =>
      new Promise<never>((_res, rej) => s.addEventListener("abort", () => rej(s.reason)));
    const t = createFetchTransport({ execute: hang });
    const p1 = t.send(mkReq({ timeoutMs: 100 }));
    await vi.advanceTimersByTimeAsync(100);
    const r1 = await p1;
    expect(!r1.ok && r1.error).toMatchObject({ kind: "timeout", retryable: true });

    const ctl = new AbortController();
    const p2 = t.send(mkReq({ signal: ctl.signal, timeoutMs: 100 }));
    ctl.abort();
    const r2 = await p2;
    expect(!r2.ok && r2.error).toMatchObject({ kind: "aborted", retryable: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns aborted without calling execute when already aborted", async () => {
    const execute = vi.fn();
    const ctl = new AbortController();
    ctl.abort();
    const r = await createFetchTransport({ execute }).send(mkReq({ signal: ctl.signal }));
    expect(!r.ok && r.error.kind).toBe("aborted");
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("T-AU-17 transport behaviour", () => {
  it("passes headers and body through to execute and returns data", async () => {
    vi.useFakeTimers();
    const execute = vi.fn(() => Promise.resolve({ status: 200, data: { a: 1 } }));
    const req = mkReq({
      timeoutMs: 1000,
      headers: { Authorization: "Bearer t", __divisionId: "d1" },
      body: { q: 1 },
    });
    const r = await createFetchTransport({ execute }).send(req);
    expect(r).toEqual({ ok: true, status: 200, data: { a: 1 } });
    expect(execute).toHaveBeenCalledTimes(1);
    const call = execute.mock.calls[0] as unknown as [GridTransportRequest, AbortSignal];
    expect(call[0].headers).toEqual({ Authorization: "Bearer t", __divisionId: "d1" });
    expect(call[0].body).toEqual({ q: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses defaultTimeoutMs when req.timeoutMs is absent", async () => {
    vi.useFakeTimers();
    const t = createFetchTransport({
      defaultTimeoutMs: 50,
      execute: (_r, s) =>
        new Promise<never>((_a, rej) => s.addEventListener("abort", () => rej(s.reason))),
    });
    const p = t.send(mkReq());
    await vi.advanceTimersByTimeAsync(50);
    expect(!(await p).ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries retryable errors with exponential backoff, then succeeds", async () => {
    vi.useFakeTimers();
    const execute = vi
      .fn()
      .mockRejectedValueOnce(httpFail(503))
      .mockRejectedValueOnce(httpFail(503))
      .mockResolvedValueOnce({ status: 200, data: "ok" });
    const onFailure = vi.fn();
    const t = createFetchTransport({
      execute,
      onFailure,
      retry: { maxRetries: 3, baseDelayMs: 100 },
    });
    const p = t.send(mkReq());
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(execute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(execute).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(199);
    expect(execute).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(await p).toEqual({ ok: true, status: 200, data: "ok" });
    expect(onFailure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T-AU-12 never retries a request marked idempotent: false, even with shouldRetry", async () => {
    const execute = vi.fn(() => Promise.reject(httpFail(503)));
    const onFailure = vi.fn();
    const r = await createFetchTransport({
      execute,
      onFailure,
      retry: { maxRetries: 3, baseDelayMs: 1, shouldRetry: () => true },
    }).send(mkReq({ idempotent: false }));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(!r.ok && r.error.kind).toBe("network");
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it("T-AU-12 retries a request marked idempotent: true like an unmarked one", async () => {
    vi.useFakeTimers();
    const execute = vi
      .fn()
      .mockRejectedValueOnce(httpFail(503))
      .mockResolvedValueOnce({ status: 200, data: "ok" });
    const p = createFetchTransport({ execute, retry: { maxRetries: 1, baseDelayMs: 10 } }).send(
      mkReq({ idempotent: true }),
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(await p).toEqual({ ok: true, status: 200, data: "ok" });
  });

  it("stops after maxRetries and reports onFailure once", async () => {
    vi.useFakeTimers();
    const execute = vi.fn(() => Promise.reject(httpFail(500)));
    const onFailure = vi.fn<(e: GridError, r: GridTransportRequest) => void>();
    const req = mkReq();
    const p = createFetchTransport({
      execute,
      onFailure,
      retry: { maxRetries: 2, baseDelayMs: 10 },
    }).send(req);
    await vi.advanceTimersByTimeAsync(1000);
    const r = await p;
    expect(execute).toHaveBeenCalledTimes(3);
    expect(!r.ok && r.error.kind).toBe("network");
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0]?.[1]).toBe(req);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not retry non-retryable errors by default, honours shouldRetry", async () => {
    const execute = vi.fn(() => Promise.reject(httpFail(404)));
    const onFailure = vi.fn();
    await createFetchTransport({
      execute,
      onFailure,
      retry: { maxRetries: 3, baseDelayMs: 1 },
    }).send(mkReq());
    expect(execute).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    const ex2 = vi.fn(() => Promise.reject(httpFail(404)));
    const p = createFetchTransport({
      execute: ex2,
      retry: {
        maxRetries: 1,
        baseDelayMs: 1,
        shouldRetry: (e, n) => e.kind === "not-found" && n === 1,
      },
    }).send(mkReq());
    await vi.advanceTimersByTimeAsync(10);
    await p;
    expect(ex2).toHaveBeenCalledTimes(2);
  });

  it("aborting during backoff stops retrying, reports aborted, no telemetry, no timers", async () => {
    vi.useFakeTimers();
    const execute = vi.fn(() => Promise.reject(httpFail(503)));
    const onFailure = vi.fn();
    const ctl = new AbortController();
    const p = createFetchTransport({
      execute,
      onFailure,
      retry: { maxRetries: 3, baseDelayMs: 1000 },
    }).send(mkReq({ signal: ctl.signal }));
    await vi.advanceTimersByTimeAsync(10);
    expect(vi.getTimerCount()).toBe(1);
    ctl.abort();
    const r = await p;
    expect(!r.ok && r.error.kind).toBe("aborted");
    expect(execute).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not report caller aborts to onFailure", async () => {
    const onFailure = vi.fn();
    const ctl = new AbortController();
    const t = createFetchTransport({
      onFailure,
      execute: (_r, s) =>
        new Promise<never>((_a, rej) => s.addEventListener("abort", () => rej(s.reason))),
    });
    const p = t.send(mkReq({ signal: ctl.signal }));
    ctl.abort();
    expect((await p).ok).toBe(false);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("reports timeouts to onFailure and uses a custom normalizeError", async () => {
    vi.useFakeTimers();
    const onFailure = vi.fn();
    const normalizeError = vi.fn(
      (_c: unknown, ctx: { timedOut: boolean }): GridError => ({
        kind: ctx.timedOut ? "timeout" : "unknown",
        message: "custom",
        retryable: ctx.timedOut,
      }),
    );
    const t = createFetchTransport({
      onFailure,
      normalizeError,
      execute: (_r, s) =>
        new Promise<never>((_a, rej) => s.addEventListener("abort", () => rej(s.reason))),
    });
    const p = t.send(mkReq({ timeoutMs: 20 }));
    await vi.advanceTimersByTimeAsync(20);
    const r = await p;
    expect(!r.ok && r.error.message).toBe("custom");
    expect(normalizeError.mock.calls[0]?.[1]).toEqual({ callerAborted: false, timedOut: true });
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never throws when execute throws synchronously or onFailure throws", async () => {
    const t = createFetchTransport({
      onFailure: () => {
        throw new Error("telemetry");
      },
      execute: () => {
        throw new Error("boom");
      },
    });
    const r = await t.send(mkReq());
    expect(!r.ok && r.error.kind).toBe("network");
  });

  it("does not repeat an answer that is no JSON", async () => {
    const execute = vi.fn(async () => ({
      status: 200,
      data: (await new Response("<html>Sign in</html>").json()) as unknown,
    }));
    const t = createFetchTransport({ execute, retry: { maxRetries: 2, baseDelayMs: 0 } });
    const r = await t.send(mkReq());
    expect(!r.ok && r.error).toMatchObject({ kind: "adapter", retryable: false });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  describe("Retry-After", () => {
    const at = Date.UTC(2026, 11, 23, 12);
    const refusing = (headers: unknown, retry: object = {}) => {
      vi.useFakeTimers();
      vi.setSystemTime(at);
      const execute = vi.fn(
        (): Promise<{ status: number; data: unknown }> =>
          Promise.reject(Object.assign(new Error("Too many"), { status: 429, headers })),
      );
      const onFailure = vi.fn();
      const t = createFetchTransport({
        execute,
        onFailure,
        retry: { maxRetries: 1, baseDelayMs: 200, ...retry },
      });
      return { execute, onFailure, sent: t.send(mkReq()) };
    };

    it.each<[string, unknown]>([
      ["seconds", new Headers({ "Retry-After": "30" })],
      ["a date", new Headers({ "Retry-After": new Date(at + 30_000).toUTCString() })],
      ["a plain object", { "Retry-After": "30" }],
    ])("is waited for: %s", async (_name, headers) => {
      const { execute, sent } = refusing(headers);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(execute).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(execute).toHaveBeenCalledTimes(2);
      const r = await sent;
      expect(!r.ok && r.error).toMatchObject({ kind: "network", retryAfterMs: expect.any(Number) });
    });

    it.each<[string, string]>([
      ["shorter than the delay of its own", "0"],
      ["a date that is over", new Date(at - 60_000).toUTCString()],
      ["no time at all", "soon"],
    ])("leaves the delay as it is: %s", async (_name, value) => {
      const { execute, sent } = refusing(new Headers({ "Retry-After": value }));
      await vi.advanceTimersByTimeAsync(199);
      expect(execute).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(execute).toHaveBeenCalledTimes(2);
      await sent;
    });

    it("above the limit is not repeated, and the error says so", async () => {
      const { execute, onFailure, sent } = refusing(new Headers({ "Retry-After": "3600" }));
      const r = await sent;
      expect(execute).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(!r.ok && r.error).toMatchObject({ status: 429, retryAfterMs: 3_600_000 });
      expect(!r.ok && r.error.message).toMatch(/The server asks to wait 3600 seconds\.$/);
      expect(onFailure).toHaveBeenCalledWith(!r.ok && r.error, expect.anything());
    });

    it("takes the limit of the app", async () => {
      const { execute, sent } = refusing(new Headers({ "Retry-After": "5" }), {
        maxRetryAfterMs: 4_000,
      });
      await sent;
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });

  it("waits as long as Retry-After of a 429 says", async () => {
    vi.useFakeTimers();
    // `if (!response.ok) throw response`: the status and the headers are those of the server.
    const execute = vi.fn(() =>
      Promise.reject(new Response(null, { status: 429, headers: { "retry-after": "30" } })),
    );
    const t = createFetchTransport({ execute, retry: { maxRetries: 2, baseDelayMs: 200 } });
    const caller = new AbortController();
    const sent = t.send(mkReq({ signal: caller.signal }));
    await vi.advanceTimersByTimeAsync(29_000);
    const tries = execute.mock.calls.length;
    caller.abort();
    await sent;
    expect(tries).toBe(1);
  });
});
