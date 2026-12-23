/** Pushes that come late, and pushes that never stop (second review of P7-c/d). */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { createGrid } from "../grid/create-grid";
import { deferredLive } from "../live/deferred-live";
import type { PatchObserver } from "../live/patch";
import { querySurface } from "../query/query-surface";
import { totals } from "./totals";
import { isTotals, openPayments, payment, PaymentServer, type Payment } from "./totals.harness";
import { Clock } from "../fetch/soak.harness";

const rows: readonly Payment[] = [
  payment("a", { amount: "10.00", account: "A" }),
  payment("b", { amount: "1.00", account: "A" }),
  payment("c", { amount: "5.00", account: "B" }),
];

/** A server whose pushes take `lag` ms, as a message bus does; its answers have the change at once. */
const openLagging = async (lag: number, isDeferred: boolean) => {
  const clock = new Clock();
  const server = new PaymentServer(clock, rows);
  const inner = server.adapter();
  const adapter: Adapter<Payment> = {
    ...inner,
    subscribe: (observer: PatchObserver<Payment>) =>
      inner.subscribe!({
        onPatches: (patches, of) => {
          // The grid's own save is not a message of the server: it is there at once.
          if (patches.some((patch) => "origin" in patch)) observer.onPatches?.(patches, of);
          else void clock.scheduleAfter(lag, () => observer.onPatches?.(patches, of));
        },
        onInvalidate: (why) => void clock.scheduleAfter(lag, () => observer.onInvalidate?.(why)),
      }),
  };
  const grid = createGrid<Payment>({
    adapter,
    getRowId: (row) => row.id,
    scheduler: clock,
    initialViewport: { containerHeight: 320, rowHeight: 32 },
    querySurface: querySurface({ searchDebounceMs: 0 }),
    totals: totals({ columns: ["amount"], by: "currency" }),
    ...(isDeferred && { live: deferredLive() }),
  });
  await clock.run(2_000);
  const cents = (text: string): bigint => BigInt(text.replace(".", ""));
  /** `ready`, the sum of the footer and the one of the rows on screen. */
  const seen = () => {
    const { totals: state, live, rows: own } = grid.getSnapshot();
    const shown = own.reduce(
      (sum, row) => (row.kind === "data" ? sum + cents(grid.getRow(row.rowId)!.amount!) : sum),
      0n,
    );
    const value = state!.values.amount as readonly { value: string }[] | undefined;
    return {
      status: state!.status,
      stale: live?.stale,
      footer: value?.[0] && cents(value[0].value),
      shown,
    };
  };
  const expectHonest = () => {
    const now = seen();
    if (now.status === "ready") expect(now.footer, JSON.stringify(now.stale)).toBe(now.shown);
  };
  return { clock, server, grid, seen, expectHonest };
};

describe("T-AG-18 defer: a push that comes after an answer that has its change already", () => {
  it.each([true, false])("a sort just after the change (defer: %s)", async (isDeferred) => {
    const h = await openLagging(300, isDeferred);
    h.server.set("a", { amount: "20.00" });
    await h.clock.run(20);
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.clock.run(10_000);
    h.expectHonest();
    h.grid.destroy();
  });
  it.each([true, false])(
    "setTotals just after another user's change (defer: %s)",
    async (isDeferred) => {
      const h = await openLagging(400, isDeferred);
      h.server.set("a", { amount: "20.00" });
      await h.clock.run(20);
      h.grid.setTotals({ columns: ["amount", "fee"], by: "currency" });
      await h.clock.run(10_000);
      h.expectHonest();
      h.grid.destroy();
    },
  );
  it.each([true, false])(
    "a save just after another user's change (defer: %s)",
    async (isDeferred) => {
      const h = await openLagging(400, isDeferred);
      h.server.set("a", { amount: "20.00" });
      await h.clock.run(20);
      h.server.save("b", "2.00");
      await h.clock.run(10_000);
      expect(h.grid.getCellValue("b", "amount")).toBe("2.00");
      h.expectHonest();
      h.grid.destroy();
    },
  );
  it.each([true, false])(
    "a filter; rows are read, a change, totals are read (defer: %s)",
    async (isDeferred) => {
      const h = await openLagging(400, isDeferred);
      h.grid.setFilter({
        kind: "predicate",
        predicate: { field: "account", op: "eq", value: "A" },
      });
      // Until the request of the rows is there and the one of the totals is not.
      const sent = () => h.server.sent.filter((s) => s.query.filter);
      for (let i = 0; i < 100 && !sent().some((s) => !isTotals(s)); i += 1) await h.clock.run(1);
      h.server.set("a", { amount: "20.00" });
      await h.clock.run(10_000);
      h.expectHonest();
      h.grid.destroy();
    },
  );
});

describe("T-AG-19 changes that never stop", () => {
  /** A push each 100 ms for a minute, with an answer in 200 ms. */
  const stream = async (push: (h: Awaited<ReturnType<typeof openPayments>>, i: number) => void) => {
    const h = await openPayments(rows);
    h.asked();
    let ready = 0;
    for (let i = 0; i < 600; i += 1) {
      push(h, i);
      await h.clock.run(100, () => void (h.state().status === "ready" && (ready += 1)));
    }
    return { h, ready };
  };
  it("about a field that no sum and no filter reads: ready all the time, and no request", async () => {
    const { h, ready } = await stream((g, i) => g.server.set("a", { fee: `${i % 90}.00` }));
    expect(h.asked()).toBe(0);
    expect(ready).toBeGreaterThan(500);
    h.grid.destroy();
  });
  it.each([
    ["amounts", (g, i) => g.server.set("a", { amount: `${i % 90}.00` })],
    ["empty pushes", (g) => g.server.pushNothing()],
  ] as [string, Parameters<typeof stream>[0]][])(
    "%s: dimmed, asked less and less, and right soon after the last one",
    async (_, push) => {
      const { h } = await stream(push);
      const gaps = h.server.sent.map(({ at }, i, all) => at! - (all[i - 1]?.at ?? at!)).slice(1);
      expect(gaps.slice(0, 4).map((gap) => Math.round(gap / 100) * 100)).toEqual([
        500, 1000, 2000, 4000,
      ]);
      expect(Math.max(...gaps)).toBeLessThan(5_050);
      expect(gaps.length).toBeLessThan(18);
      expect(h.state().status).toBe("loading");
      await h.settle(1_300);
      expect(h.state().status).toBe("ready");
      // And the next change is asked about at once again.
      h.asked();
      await h.settle(1_000);
      h.server.set("a", { amount: "77.00" });
      await h.settle(20);
      expect(h.asked()).toBe(1);
      h.grid.destroy();
    },
  );
});

describe("T-AG-18 deferred changes", () => {
  it("the normal case: a change long after the last read waits, and the totals stay ready", async () => {
    const h = await openPayments(rows, { grid: { live: deferredLive() } });
    h.server.set("a", { amount: "20.00" });
    h.server.set("b", { amount: "3.00" });
    await h.settle(10_000);
    expect(`${h.state().status} ${h.sums()}`).toBe("ready GBP 16.00");
    void h.grid.applyPending();
    await h.settle(300); // it came so soon that nobody knows whether the totals have it
    h.server.set("a", { amount: "30.00" });
    await h.settle(10_000);
    expect(h.state().status).toBe("unavailable");
    h.grid.refresh();
    await h.settle(10_000);
    expect(`${h.state().status} ${h.sums()}`).toBe("ready GBP 38.00");
    h.grid.destroy();
  });
});
