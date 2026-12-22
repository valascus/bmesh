/**
 * Query changes plan at the end of their own task (PF-VS sort): at most one `query-changed` fetch per
 * frame (INV-1), and renderers skip the loading state when the adapter answers in the same task.
 */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, flushMicrotasks } from "./fetch-determinism.harness";

interface Row {
  id: string;
  amount: number;
  region: string;
}
const rows: Row[] = Array.from({ length: 60 }, (_, i) => ({
  id: String(i),
  amount: (i * 7) % 60,
  region: i % 2 === 0 ? "EU" : "US",
}));
const memory = (): Adapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "region", field: "region", type: "string" },
    ],
    getRowId: (r) => r.id,
  });
/** Holds every response until `release()`. */
const slow = () => {
  const inner = memory();
  let open: (() => void)[] = [];
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    async getRows(query, ctx) {
      await new Promise<void>((resolve) => open.push(resolve));
      return inner.getRows(query, ctx);
    },
  };
  return {
    adapter,
    release: async () => {
      for (const resolve of open) resolve();
      open = [];
      await flushMicrotasks();
    },
  };
};
const desc = [{ field: "amount" as const, direction: "desc" as const }];
const asc = [{ field: "amount" as const, direction: "asc" as const }];

const setup = async (adapter: Adapter<Row> = memory()) => {
  const h = createFetchHarness({ adapter, getRowId: (r) => r.id });
  await h.settle();
  h.adapter.resetCalls();
  return h;
};

describe("query plan at the end of the task", () => {
  it("fetches and publishes the new rows without waiting for a frame", async () => {
    const h = await setup();
    h.grid.setSort(desc);
    expect(h.adapter.calls).toHaveLength(0); // still mergeable
    await flushMicrotasks(); // no scheduler tick
    expect(h.adapter.calls).toHaveLength(1);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(h.grid.getLoadedRows()[0]?.amount).toBe(59);
    h.destroy();
  });

  it("INV-1: a second change in a later task of the same frame waits for the frame", async () => {
    const h = await setup();
    h.grid.setSort(desc);
    await flushMicrotasks();
    h.grid.setSort(asc);
    await flushMicrotasks();
    h.grid.setSort([{ field: "region", direction: "asc" }]);
    await flushMicrotasks();
    expect(h.adapter.calls).toHaveLength(1);
    h.scheduler.tick();
    await flushMicrotasks();
    expect(h.adapter.calls).toHaveLength(2);
    // That frame has had its query plan too.
    h.grid.setSort(desc);
    await flushMicrotasks();
    expect(h.adapter.calls).toHaveLength(2);
    await h.settle();
    expect(h.adapter.calls).toHaveLength(3);
    expect(h.grid.getLoadedRows()[0]?.amount).toBe(59);
    h.destroy();
  });

  it.each(["stop", "destroy"] as const)("%s() cancels a pending microtask plan", async (end) => {
    const h = await setup();
    h.grid.setSort(desc);
    h.grid[end]();
    await flushMicrotasks();
    expect(h.adapter.calls).toHaveLength(0);
    expect(h.scheduler.pendingFrameCount()).toBe(0);
    if (end === "stop") {
      h.grid.start();
      await h.settle();
      expect(h.adapter.calls).toHaveLength(1);
      expect(h.grid.getLoadedRows()[0]?.amount).toBe(59);
      h.destroy();
    }
  });

  it("subscribers hear the loading state at once; renderers skip it when the answer is immediate", async () => {
    const h = await setup();
    const all: string[] = [];
    const rendered: string[] = [];
    h.grid.subscribe(() => all.push(h.grid.getSnapshot().queryState.kind));
    h.grid.subscribe(() => rendered.push(h.grid.getSnapshot().queryState.kind), { render: true });
    h.grid.setSort(desc);
    expect(all).toEqual(["refreshing"]);
    expect(rendered).toEqual([]);
    await flushMicrotasks();
    expect(new Set(rendered)).toEqual(new Set(["success"]));
    const count = rendered.length;
    await h.settle();
    expect(rendered).toHaveLength(count); // nothing left to announce
    h.destroy();
  });

  it("renderers get the loading state on the next frame when the adapter is slow, or on stop()", async () => {
    const s = slow();
    const h = createFetchHarness({ adapter: s.adapter, getRowId: (r) => r.id });
    await h.settle();
    await s.release();
    await h.settle();
    const rendered: string[] = [];
    h.grid.subscribe(() => rendered.push(h.grid.getSnapshot().queryState.kind), { render: true });
    h.grid.setSort(desc);
    await flushMicrotasks();
    expect(rendered).toEqual([]);
    h.scheduler.tick();
    expect(rendered).toEqual(["refreshing"]);
    await s.release();
    expect(rendered.at(-1)).toBe("success");
    rendered.length = 0;
    h.grid.setSort(asc);
    h.grid.stop();
    expect(rendered.length).toBeGreaterThan(0);
    h.destroy();
  });
});
