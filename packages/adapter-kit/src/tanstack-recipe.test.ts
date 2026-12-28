/** The TanStack Query recipe of `adapters.md`, as it stands there, over the real library. */
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as kit from "@bmesh/adapter-kit";
import * as core from "@bmesh/core";
import { onlineManager, QueryClient } from "@tanstack/query-core";
import { describe, expect, it } from "vitest";

interface Order {
  id: string;
  amount: number;
}
type Page = { rows: Order[]; total: number };
type Fetch = (query: core.Query<Order>, signal: AbortSignal) => Promise<Page>;

const guide = readFileSync(
  new URL("../../../apps/docs/src/content/docs/adapters.md", import.meta.url),
  "utf8",
);
const recipe = [...guide.matchAll(/```ts\n([\s\S]*?)```/g)]
  .map(([, code]) => code!)
  .find((code) => code.includes("createOrdersAdapter"))!;
const code = stripTypeScriptTypes(recipe).replace(/^import .*$/gm, "");
const make = new Function(
  "createCallbackAdapter",
  "mapRequestError",
  "err",
  "ok",
  "fetchOrders",
  `${code}\nreturn createOrdersAdapter;`,
) as (...args: unknown[]) => (client: QueryClient) => core.Adapter<Order>;
/** Two adapters over one server come from one module, as in an app. */
const modules = new Map<Fetch, (client: QueryClient) => core.Adapter<Order>>();
const adapterOver = (client: QueryClient, fetchOrders: Fetch): core.Adapter<Order> => {
  const create =
    modules.get(fetchOrders) ??
    make(kit.createCallbackAdapter, kit.mapRequestError, core.err, core.ok, fetchOrders);
  modules.set(fetchOrders, create);
  return create(client);
};

/** A server that reads when it is asked, and answers when the test says so. */
const server = () => {
  let amount = 1;
  const waiting: (() => void)[] = [];
  const fetchOrders: Fetch = (_query, signal) => {
    const page: Page = { rows: [{ id: "1", amount }], total: 1 };
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      waiting.push(() => resolve(page));
    });
  };
  return {
    fetchOrders,
    asked: () => waiting.length,
    change: () => void (amount += 1),
    answer: () => waiting.forEach((send) => send()),
  };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const query: core.Query<Order> = { range: { kind: "offset", offset: 0, limit: 50 } };
const amountOf = (result: core.GetRowsResult<Order>): unknown =>
  result.ok && result.value.kind === "flat" ? result.value.rows[0]?.amount : result;
const gridOn = (adapter: core.Adapter<Order>) =>
  core.createGrid<Order>({ adapter, getRowId: ({ id }) => id });
const shown = (grid: core.GridApi<Order>) =>
  grid.getSnapshot().rows.map((row) => (row.kind === "data" ? row.row.amount : row.kind));

describe("the TanStack Query recipe", () => {
  it("reads the grid again after an invalidation, once for several, and each time", async () => {
    const client = new QueryClient();
    const { fetchOrders, answer, asked, change } = server();
    const grid = gridOn(adapterOver(client, fetchOrders));
    await settle();
    answer();
    await settle();
    expect(shown(grid)).toEqual([1]);
    for (const [amount, requests] of [
      [2, 2],
      [3, 3],
    ]) {
      change();
      void client.invalidateQueries({ queryKey: ["orders"] });
      void client.invalidateQueries({ queryKey: ["orders"] });
      await settle();
      answer();
      await settle();
      expect([shown(grid), asked()]).toEqual([[amount], requests]);
    }
    grid.destroy();
  });

  it("reads every grid on the client again after one invalidation", async () => {
    const client = new QueryClient();
    const { fetchOrders, answer, change } = server();
    const grids = [1, 2].map(() => gridOn(adapterOver(client, fetchOrders)));
    await settle();
    answer();
    await settle();
    change();
    void client.invalidateQueries({ queryKey: ["orders"] });
    await settle();
    answer();
    await settle();
    expect(grids.map(shown)).toEqual([[2], [2]]);
    grids.forEach((grid) => grid.destroy());
  });

  it("a refresh while the page is still on its way shows the rows of after the change", async () => {
    const client = new QueryClient();
    const { fetchOrders, answer, change } = server();
    const grid = gridOn(adapterOver(client, fetchOrders));
    await settle();
    change();
    grid.refresh();
    await settle();
    answer();
    await settle();
    expect(shown(grid)).toEqual([2]);
    grid.destroy();
  });

  it("a grid that goes away does not fail the page of another one on the same client", async () => {
    const client = new QueryClient();
    const { fetchOrders, answer } = server();
    const first = gridOn(adapterOver(client, fetchOrders));
    const second = gridOn(adapterOver(client, fetchOrders));
    await settle();
    first.destroy();
    await settle();
    answer();
    await settle();
    expect((second.getSnapshot().queryState as { error?: unknown }).error).toBeUndefined();
    expect(shown(second)).toEqual([1]);
    second.destroy();
  });

  it("a page that is asked for after a change is not the one that another grid asked for before it", async () => {
    const client = new QueryClient();
    const { fetchOrders, answer, change } = server();
    const first = adapterOver(client, fetchOrders).getRows(query);
    await settle();
    change();
    const second = adapterOver(client, fetchOrders).getRows(query);
    await settle();
    answer();
    expect(amountOf(await first)).toBe(1);
    expect(amountOf(await second)).toBe(2);
  });

  it("a cancelled refresh of one grid does not give another one the rows of before as new ones", async () => {
    const client = new QueryClient();
    const { fetchOrders, answer, change } = server();
    const [one, two] = [adapterOver(client, fetchOrders), adapterOver(client, fetchOrders)];
    const before = one.getRows(query);
    await settle();
    answer();
    await before;
    change();
    const controller = new AbortController();
    void one.getRows(query, { signal: controller.signal });
    const refreshed = two.getRows(query);
    await settle();
    controller.abort();
    await settle();
    answer();
    expect(amountOf(await refreshed)).toBe(2);
  });

  it("says that a request failed while the browser is offline, and does not wait for ever", async () => {
    const client = new QueryClient();
    onlineManager.setOnline(false);
    try {
      const failing: Fetch = () => Promise.reject(new TypeError("Failed to fetch"));
      const result = await Promise.race([
        adapterOver(client, failing).getRows(query),
        settle().then(() => "still waiting"),
      ]);
      expect(result).toMatchObject({ ok: false, error: { kind: "network" } });
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
