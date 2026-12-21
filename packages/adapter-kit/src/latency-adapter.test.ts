import { ok, type Adapter, type GetRowsResult, type Query } from "@bmesh/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLatencyAdapter } from "./latency-adapter";

interface Row {
  id: string;
}

const query: Query<Row> = { range: { kind: "offset", offset: 0, limit: 10 } };

const makeInner = (): Adapter<Row> & { getRows: ReturnType<typeof vi.fn> } => ({
  capabilities: { id: "caps" } as never,
  columns: [{ id: "id", field: "id", type: "string" }],
  getRows: vi.fn(
    async (): Promise<GetRowsResult<Row>> =>
      ok({ kind: "flat", rows: [{ id: "a" }], totalCount: 1 }),
  ),
});

describe("createLatencyAdapter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("delegates capabilities and columns", () => {
    const inner = makeInner();
    const adapter = createLatencyAdapter(inner);
    expect(adapter.capabilities).toBe(inner.capabilities);
    expect(adapter.columns).toBe(inner.columns);
  });

  it("delays getRows by baseMs ± jitterMs and then calls the wrapped adapter", async () => {
    const inner = makeInner();
    const adapter = createLatencyAdapter(inner, { seed: 20261221, baseMs: 120, jitterMs: 40 });
    const pending = adapter.getRows(query);
    expect(inner.getRows).not.toHaveBeenCalled();
    const [delay] = adapter.delays;
    expect(delay).toBeGreaterThanOrEqual(80);
    expect(delay).toBeLessThanOrEqual(160);

    await vi.advanceTimersByTimeAsync(delay! - 1);
    expect(inner.getRows).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(inner.getRows).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(adapter.calls).toBe(1);
  });

  it("is deterministic for a seed and varies across seeds", async () => {
    const run = async (seed: number): Promise<number[]> => {
      const adapter = createLatencyAdapter(makeInner(), { seed });
      const calls = Array.from({ length: 20 }, () => adapter.getRows(query));
      await vi.advanceTimersByTimeAsync(1_000);
      await Promise.all(calls);
      return [...adapter.delays];
    };
    const a = await run(20261221);
    const b = await run(20261221);
    const c = await run(7);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(new Set(a).size).toBeGreaterThan(10);
    for (const delay of a) {
      expect(delay).toBeGreaterThanOrEqual(80);
      expect(delay).toBeLessThanOrEqual(160);
    }
  });

  it("honours a signal aborted during the delay and never reaches the wrapped adapter", async () => {
    const inner = makeInner();
    const adapter = createLatencyAdapter(inner, { baseMs: 100, jitterMs: 0 });
    const controller = new AbortController();
    const pending = adapter.getRows(query, { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(40);
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ ok: false, error: { kind: "aborted" } });
    await vi.advanceTimersByTimeAsync(500);
    expect(inner.getRows).not.toHaveBeenCalled();
    expect(adapter.aborted).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("short-circuits a pre-aborted signal without starting a timer", async () => {
    const inner = makeInner();
    const adapter = createLatencyAdapter(inner);
    const controller = new AbortController();
    controller.abort();
    const result = await adapter.getRows(query, { signal: controller.signal });
    expect(result).toMatchObject({ ok: false, error: { kind: "aborted" } });
    expect(vi.getTimerCount()).toBe(0);
    expect(adapter.delays).toEqual([]);
    expect(inner.getRows).not.toHaveBeenCalled();
  });

  it("passes the context through and delays exportRows when the wrapped adapter has it", async () => {
    const inner = makeInner();
    const exportRows = vi.fn(async () => ok("csv" as const));
    const adapter = createLatencyAdapter({ ...inner, exportRows } as Adapter<Row>, {
      baseMs: 50,
      jitterMs: 0,
    });
    const controller = new AbortController();
    const pending = adapter.exportRows!({} as never, { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(50);
    await expect(pending).resolves.toEqual({ ok: true, value: "csv" });
    expect(exportRows).toHaveBeenCalledWith({}, { signal: controller.signal });
    expect(createLatencyAdapter(inner).exportRows).toBeUndefined();
  });

  it("forwards subscribe to the wrapped adapter", () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const adapter = createLatencyAdapter({ ...makeInner(), subscribe });
    const observer = {};
    expect(adapter.subscribe!(observer)).toBe(unsubscribe);
    expect(subscribe).toHaveBeenCalledWith(observer);
  });
});
