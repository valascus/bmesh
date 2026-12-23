/**
 * Totals at random (T-AG-09, INV-10): all rows are loaded, so whatever happened, totals that are shown as
 * right are the sums of the rows on screen. The oracle adds up in BigInt cents by itself.
 */
import { expect, it } from "vitest";
import { prng } from "../fetch/soak.harness";
import { deferredLive } from "../live/deferred-live";
import { isTotals, openPayments, payment, type Payment } from "./totals.harness";

const cents = (text: string): bigint => BigInt(text.replace(".", ""));
const sumOf = (rows: readonly Payment[]): string => {
  const sums = new Map<string, bigint>();
  for (const { currency, amount } of rows) {
    if (amount !== null) sums.set(currency!, (sums.get(currency!) ?? 0n) + cents(amount));
  }
  return [...sums]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([currency, sum]) => `${currency} ${sum}`)
    .join(",");
};

const SEEDS = 150;
it.each(["apply", "defer"] as const)(
  "T-AG-09 random acts, changes and failures (%s): right totals are those of the rows on screen",
  async (mode) => {
    let ready = 0;
    let missing = 0;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const rand = prng(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(rand() * of.length)]!;
      const money = () =>
        `${rand() < 0.3 ? "-" : ""}${Math.floor(rand() * 999)}.${10 + Math.floor(rand() * 89)}`;
      let next = 0;
      const make = (): Payment =>
        payment(`p${(next += 1)}`, {
          currency: pick(["GBP", "EUR", "USD"]),
          amount: rand() < 0.1 ? null : money(),
          account: pick(["A", "B"]),
        });
      const h = await openPayments(
        Array.from({ length: 8 }, make),
        mode === "defer" ? { grid: { live: deferredLive() } } : {},
      );
      const { grid, server } = h;
      const said: string[] = [];
      const check = (when: string, atRest: boolean): void => {
        const { totals, queryState, live } = grid.getSnapshot();
        if (!atRest || totals!.status !== "ready" || queryState.kind !== "success") return;
        const shown = Object.fromEntries(
          (totals!.values.amount as readonly { dimension: string; value: string }[]).map((e) => [
            e.dimension,
            cents(e.value),
          ]),
        );
        const text = Object.entries(shown)
          .map(([currency, sum]) => `${currency} ${sum}`)
          .join(",");
        const rows = grid.getLoadedRows();
        expect(text, `seed ${seed} ${when}: ${said.join("; ")} ${JSON.stringify(live)}`).toBe(
          sumOf(rows),
        );
        expect(totals!.count).toBe(rows.length);
      };
      for (let step = 0; step < 14; step += 1) {
        server.rowsMs = pick([10, 60, 200]);
        server.totalsMs = pick([10, 60, 200]);
        server.failTotals = rand() < 0.08;
        server.failRows = rand() < 0.08;
        const act = pick([
          "amount",
          "amount",
          "account",
          "insert",
          "remove",
          "filter",
          "filter",
          "sort",
          "refresh",
          "stop",
          "retry",
          "apply",
          "invalidate",
          "search",
        ] as const);
        said.push(act);
        const target = pick(server.rows)?.id;
        if (act === "amount" && target) server.set(target, { amount: money() });
        if (act === "account" && target) server.set(target, { account: pick(["A", "B"]) });
        if (act === "insert") server.insert(make(), Math.floor(rand() * server.rows.length));
        if (act === "remove" && server.rows.length > 2 && target) server.remove(target);
        if (act === "filter") {
          const value = pick(["A", "B", undefined] as const);
          grid.setFilter(
            value
              ? { kind: "predicate", predicate: { field: "account", op: "eq", value } }
              : undefined,
          );
        }
        if (act === "sort") grid.setSort([{ field: "amount", direction: pick(["asc", "desc"]) }]);
        if (act === "refresh") grid.refresh();
        if (act === "retry") grid.retry();
        if (act === "apply" && mode === "defer") void grid.applyPending();
        if (act === "invalidate") server.invalidate();
        if (act === "search") grid.setSearch(pick(["", "GBP", "EUR"]));
        if (act === "stop") {
          grid.stop();
          await h.settle(pick([0, 50]));
          grid.start();
        }
        const isLong = rand() < 0.3;
        await h.settle(isLong ? 5_000 : pick([0, 5, 30, 120]));
        check(`step ${step}`, isLong);
      }
      server.failTotals = server.failRows = false;
      await h.settle(5_000);
      grid.retry();
      await h.settle(5_000);
      check("end", true);
      // A grid at rest asks for nothing.
      server.sent = [];
      await h.settle(60_000);
      expect(server.sent.filter(isTotals)).toEqual([]);
      if (mode === "defer") void grid.applyPending();
      await h.settle(5_000);
      check("applied", true);
      if (grid.getSnapshot().totals!.status === "ready") ready += 1;
      else missing += 1;
      grid.destroy();
    }
    // After everything was read and applied there are always totals.
    expect({ ready, missing }).toEqual({ ready: SEEDS, missing: 0 });
  },
  30_000,
);
