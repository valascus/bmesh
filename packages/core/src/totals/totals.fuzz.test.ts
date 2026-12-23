/**
 * Totals at random (T-AG-09, INV-10): every row is in the window, so at every step totals that are `ready`
 * are the sums of the rows on screen. The oracle is the screen, not the server, and adds BigInt cents by
 * itself.
 */
import { expect, it } from "vitest";
import type { FilterExpr } from "../adapter/query";
import { querySurface } from "../query/query-surface";
import { createRequestScheduler } from "../fetch/request-scheduler";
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

const ACTS = (
  "amount amount account account insert remove filter filter filter " +
  "sort refresh stop retry apply invalidate search nothing save"
).split(" ");
/** `TOTALS_SEEDS=1000 TOTALS_FROM=1` for a long run. */
const SEEDS = Number(process.env.TOTALS_SEEDS ?? 150);
const FROM = Number(process.env.TOTALS_FROM ?? 1);

it.each([
  { name: "apply" },
  { name: "defer", isDeferred: true },
  { name: "apply, grouped", isGrouped: true },
  { name: "defer, grouped", isDeferred: true, isGrouped: true },
  { name: "no pushes", isBlind: true },
  { name: "late pushes", isLate: true },
  { name: "defer, late pushes", isDeferred: true, isLate: true },
  { name: "grouped, late pushes", isGrouped: true, isLate: true },
  { name: "defer, grouped, late pushes", isDeferred: true, isGrouped: true, isLate: true },
  { name: "computed filter", isComputed: true },
  { name: "defer, computed filter", isDeferred: true, isComputed: true },
])(
  "T-AG-09 at random ($name): totals that are ready are the sums of the rows on screen",
  async ({ isDeferred, isGrouped, isBlind, isLate, isComputed }) => {
    let checked = 0;
    for (let seed = FROM; seed < FROM + SEEDS; seed += 1) {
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
      const h = await openPayments(Array.from({ length: 6 }, make), {
        isLive: !isBlind,
        grid: {
          // No request waits for a slot: it arrives when it is sent.
          requestScheduler: createRequestScheduler({ maxConcurrent: 50, startWhenIdle: true }),
          ...(isDeferred && { live: deferredLive() }),
          ...(isComputed && {
            querySurface: querySurface({
              searchDebounceMs: 0,
              computedColumns: [{ id: "size", expression: "size", dataType: "string" }],
            }),
          }),
        },
      });
      const { grid, server } = h;
      if (isLate) server.lag = () => Math.floor(rand() * 400);
      if (isGrouped) {
        grid.setGroupBy([{ field: "currency" }]);
        grid.expandAllGroups();
        await h.settle();
      }
      const said: string[] = [];
      const changedAt = new Map<string, number>();
      /** Without pushes a change that keeps the count is noticed by a refresh only. */
      let isUntold = false;
      const check = (when: string): void => {
        const { totals, queryState, totalCount, rows } = grid.getSnapshot();
        if (totals!.status !== "ready" || queryState.kind !== "success") return;
        // The server has a change and has not told it: nobody can know.
        if (server.onTheWay > 0) return;
        const shown = rows.flatMap((row) => (row.kind === "data" ? [grid.getRow(row.rowId)!] : []));
        if (rows.some((row) => row.kind === "placeholder") || shown.length !== (totalCount ?? 0)) {
          return; // not all of them are here
        }
        const why = `seed ${seed} ${when}: ${said.join("; ")}`;
        expect(totals!.count, why).toBe(shown.length);
        if (isUntold) return;
        const sums = totals!.values.amount as readonly { dimension: string; value: string }[];
        expect(sums.map((e) => `${e.dimension} ${cents(e.value)}`).join(","), why).toBe(
          sumOf(shown),
        );
        // The subtotals are of the same moment.
        let group = "";
        const groups = new Map<string, Payment[]>();
        for (const row of rows) {
          if (row.kind === "group") groups.set((group = row.rowId), []);
          else if (row.kind === "data") groups.get(group)?.push(grid.getRow(row.rowId)!);
        }
        for (const row of rows) {
          if (row.kind !== "group") continue;
          const own = row.group.aggregations.amount as unknown as typeof sums;
          expect(own.map((e) => `${e.dimension} ${cents(e.value)}`).join(","), why).toBe(
            sumOf(groups.get(row.rowId)!),
          );
        }
        checked += 1;
      };
      for (let step = 0; step < 14; step += 1) {
        server.rowsMs = pick([10, 60, 200]);
        server.totalsMs = pick([10, 60, 200]);
        server.failTotals = rand() < 0.08;
        server.failRows = rand() < 0.12;
        const act = pick(ACTS);
        const target = pick(server.rows)?.id;
        if (target && ["amount", "account", "save", "remove", "insert"].includes(act)) {
          isUntold ||= isBlind === true;
        }
        if ((act === "amount" || act === "account") && target) changedAt.set(target, h.clock.t);
        if (act === "amount" && target) server.set(target, { amount: money() });
        if (act === "account" && target) server.set(target, { account: pick(["A", "B"]) });
        // A late push of this row would put its older value over the save: a row that is out of date, as
        // the adapter told it, and no matter of the totals.
        const isFree = h.clock.t - (changedAt.get(target ?? "") ?? -Infinity) > 800;
        // A user edits what is on screen.
        const isHere = target !== undefined && grid.getRow(target) !== undefined;
        if (act === "save" && isHere && !isBlind && (!isLate || isFree)) {
          server.save(target, money());
        }
        if (act === "insert" && server.rows.length < 9) {
          server.insert(make(), Math.floor(rand() * server.rows.length));
        }
        if (act === "remove" && server.rows.length > 2 && target) server.remove(target);
        if (act === "nothing") server.pushNothing();
        if (act === "invalidate") server.invalidate();
        if (act === "filter") {
          const field = isComputed ? "size" : "account";
          const value = pick([...(isComputed ? ["small", "big"] : ["A", "B"]), undefined]);
          const filter = { kind: "predicate", predicate: { field, op: "eq", value } };
          grid.setFilter(value === undefined ? undefined : (filter as FilterExpr<Payment>));
        }
        if (act === "sort") grid.setSort([{ field: "amount", direction: pick(["asc", "desc"]) }]);
        if (act === "refresh") grid.refresh();
        if (act === "retry") grid.retry();
        if (act === "apply" && isDeferred) void grid.applyPending();
        if (act === "search") grid.setSearch(pick(["", "GBP", "EUR"]));
        if (act === "stop") {
          grid.stop();
          await h.settle(pick([0, 50]));
          grid.start();
        }
        const wait = pick([0, 5, 30, 120, 300, 5_000]);
        said.push(`${act} +${wait}`);
        await h.clock.run(wait, () => check(`in step ${step}`));
        check(`step ${step}`);
      }
      server.failTotals = server.failRows = false;
      await h.settle(5_000);
      grid.refresh();
      await h.settle(5_000);
      isUntold = false;
      check("refreshed");
      const asked = server.sent.filter(isTotals);
      asked.forEach(({ query, at }, i) => {
        const before = asked[i - 1];
        const isSame = before && JSON.stringify(before.query) === JSON.stringify(query);
        if (isSame)
          expect(at! - before.at!, `seed ${seed}: ${said.join("; ")}`).toBeGreaterThanOrEqual(500);
      });
      // Everything was read and nothing waits: there are totals, and a grid at rest asks for nothing.
      const { totals, live } = grid.getSnapshot();
      expect(totals!.status, `seed ${seed}: ${said.join("; ")} ${JSON.stringify(live)}`).toBe(
        "ready",
      );
      server.sent = [];
      await h.settle(60_000);
      expect(server.sent.filter(isTotals)).toEqual([]);
      grid.destroy();
    }
    // The check is not an empty one.
    expect(checked).toBeGreaterThan(SEEDS * (isBlind ? 2 : 5));
  },
  30_000,
);
