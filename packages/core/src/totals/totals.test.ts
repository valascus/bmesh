/** Totals (P7 stream c): D-20, master plan §7.10 and §8.6, E-23, E-117 to E-122, INV-7, INV-10. */
import { describe, expect, it } from "vitest";
import type { FilterExpr } from "../adapter/query";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { deferredLive } from "../live/deferred-live";
import { querySurface } from "../query/query-surface";
import { scopedSelection } from "../selection/selection-store";
import { getSelectionSummary } from "../selection/selection-summary";
import type { ColumnDef } from "../columns/column-def";
import { formatTotal } from "./format-total";
import { totals } from "./totals";
import {
  isTotals,
  openPayments,
  payment,
  paymentColumns,
  ROWS_MS,
  TOTALS_MS,
  type Payment,
} from "./totals.harness";

const rows: readonly Payment[] = [
  payment("a", { amount: "10.10", account: "A" }),
  payment("b", { amount: "-0.20", account: "B" }),
  payment("c", { amount: "1200", currency: "JPY", account: "A" }),
  payment("d", { amount: "5.00", currency: "EUR", account: "B" }),
  payment("e", { amount: null, account: "B" }),
];
const inAccount = (value: string): FilterExpr<Payment> => ({
  kind: "predicate",
  predicate: { field: "account", op: "eq", value },
});
const ALL = "EUR 5.00,GBP 9.90,JPY 1200";

describe("totals of all rows that match", () => {
  it("T-AG-01 one aux request with a reason; exact sums over the full match, sorted by currency", async () => {
    const many = Array.from({ length: 300 }, (_, i) =>
      payment(`p${i}`, { amount: "90071992547409.93", currency: i % 2 ? "USD" : "EUR" }),
    );
    const h = await openPayments(many);
    // 150 times this is far beyond what a JS number holds.
    expect(h.sums()).toBe("EUR 13510798882111489.50,USD 13510798882111489.50");
    expect(h.state()).toMatchObject({ status: "ready", count: 300, countPrecision: "exact" });
    const [request] = h.server.sent.filter(isTotals);
    expect(h.asked()).toBe(1);
    expect(request!.reason).toEqual({ kind: "aux", op: "totals" });
    expect(request!.query).toEqual({
      range: { kind: "offset", offset: 0, limit: 1 },
      aggregations: [{ function: "sum", field: "amount", as: "amount", by: "currency" }],
    });
    h.grid.destroy();
  });

  it("T-AG-01 one request per query change; none for sorting, paging, selecting or at rest", async () => {
    const h = await openPayments(Array.from({ length: 400 }, (_, i) => payment(`p${i}`)));
    h.asked();
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    h.grid.setViewport({ scrollTop: 8_000 });
    await h.settle();
    h.grid.focusCell("p1");
    await h.settle(60_000);
    expect(h.asked()).toBe(0);
    expect(h.state().status).toBe("ready");

    // Three changes of one turn are one query.
    h.grid.setFilter(inAccount("A"));
    h.grid.setFilterSlot("quick:x", inAccount("A"));
    h.grid.setSearch("A");
    await h.settle();
    expect(h.asked()).toBe(1);
    h.grid.setParams({ mode: 2 });
    await h.settle();
    expect(h.asked()).toBe(1);
    h.grid.refresh();
    await h.settle();
    expect(h.asked()).toBe(1);
    h.grid.destroy();
  });

  it("T-AG-04 group rows have the subtotals of all their rows; the totals stay those of the match", async () => {
    const h = await openPayments(rows);
    h.asked();
    h.grid.setGroupBy([{ field: "account" }]);
    await h.settle();
    expect(h.asked()).toBe(0);
    const groups = h.grid
      .getSnapshot()
      .rows.flatMap((row) => (row.kind === "group" ? [row.group] : []));
    expect(groups.map((group) => [group.key, group.aggregations.amount])).toEqual([
      [
        "A",
        expect.arrayContaining([expect.objectContaining({ dimension: "GBP", value: "10.10" })]),
      ],
      ["B", expect.arrayContaining([expect.objectContaining({ dimension: "EUR", value: "5.00" })])],
    ]);
    expect(h.sums()).toBe(ALL);
    // Folding asks for nothing.
    h.grid.toggleGroup(h.grid.getSnapshot().rows[0]!.rowId);
    await h.settle();
    expect(h.asked()).toBe(0);
    expect(h.grid.getState().aggregations ?? []).toEqual([]); // not part of a saved state
    h.grid.destroy();
  });

  it("T-AG-04 groupSubtotals: false leaves the group rows alone", async () => {
    const h = await openPayments(rows, {
      grid: { totals: totals({ columns: ["amount"], by: "currency", groupSubtotals: false }) },
    });
    h.grid.setGroupBy([{ field: "account" }]);
    await h.settle();
    const [first] = h.grid.getSnapshot().rows;
    expect(first?.kind === "group" && first.group.aggregations).toEqual({});
    expect(h.sums()).toBe(ALL);
    h.grid.destroy();
  });

  it("T-AG-05 all amounts null: no sums, shown as –", async () => {
    const h = await openPayments([payment("a", { amount: null }), payment("b", { amount: null })]);
    expect(h.state().status).toBe("ready");
    expect(formatTotal(h.state().values.amount!)).toEqual(["–"]);
    h.grid.destroy();
  });

  it("T-AG-06 the count has the precision of the server; without one there is no number", async () => {
    const approximate = await openPayments(rows, { capabilities: { totalCount: "approximate" } });
    expect(approximate.state()).toMatchObject({ count: 5, countPrecision: "approximate" });
    approximate.grid.destroy();
    const none = await openPayments(rows, { capabilities: { totalCount: "none" } });
    expect(none.state()).toMatchObject({ count: undefined, countPrecision: "none" });
    expect(none.sums()).toBe(ALL);
    none.grid.destroy();
  });

  it("T-AG-07 the summary of a select-all has the same exact sums as the totals", async () => {
    const adapter = new InMemoryAdapter({
      rows,
      columns: paymentColumns,
      getRowId: (row) => row.id,
    });
    const grid = createGrid<Payment>({
      adapter,
      getRowId: (row) => row.id,
      selection: scopedSelection(),
      totals: totals({ columns: ["amount"], by: "currency" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    grid.selectAllMatching();
    const summary = await getSelectionSummary(grid, {
      aggregations: [{ field: "amount", function: "sum", as: "amount", by: "currency" }],
    });
    expect(summary.ok && summary.value.byDimension).toEqual(
      grid.getSnapshot().totals!.values.amount,
    );
    grid.destroy();
  });

  it("T-AG-08 an adapter that cannot sum per currency is not asked: unavailable", async () => {
    const h = await openPayments(rows, {
      capabilities: { aggregations: { enabled: true, functions: ["sum"], byDimension: false } },
    });
    expect(h.asked()).toBe(0);
    expect(h.state()).toMatchObject({ status: "unavailable", columns: ["amount"], values: {} });
    // It can add them all up, when the app says that this is right.
    expect(h.grid.setTotals({ columns: ["amount"] }).ok).toBe(true);
    await h.settle();
    expect(h.state().status).toBe("ready");
    h.grid.destroy();
  });

  it("T-AG-08 an answer without the sums is unavailable, not zero", async () => {
    const h = await openPayments(rows);
    h.server.isSilent = true;
    h.grid.refresh();
    await h.settle();
    expect(h.state()).toMatchObject({ status: "unavailable", values: {}, count: undefined });
    h.grid.destroy();
  });

  it("T-AG-10 hiding and showing a totals column asks for nothing", async () => {
    const h = await openPayments(rows);
    h.asked();
    h.grid.setColumnVisibility("amount", false);
    await h.settle();
    h.grid.setColumnVisibility("amount", true);
    h.grid.setColumnOrder(["amount", "id", "account", "currency", "fee"]);
    await h.settle();
    expect(h.server.sent).toEqual([]);
    expect(h.sums()).toBe(ALL);
    h.grid.destroy();
  });

  it("T-AG-10 a computed column: summed while hidden, and showing one asks for no totals", async () => {
    const columns = [
      ...paymentColumns,
      {
        id: "net",
        field: "net",
        type: "currency",
        currency: "GBP",
        source: { kind: "computed", expression: "net" },
      },
      { id: "word", field: "word", type: "string", source: { kind: "computed", expression: "w" } },
    ] as unknown as ColumnDef<Payment>[];
    const adapter = new InMemoryAdapter<Payment>({
      rows,
      columns,
      getRowId: (row) => row.id,
      computedColumns: computeColumns(({ id }, row) => (id === "net" ? row.amount : "w")),
    });
    let asked = 0;
    const { getRows } = adapter;
    adapter.getRows = (query, ctx) => {
      if (ctx?.reason?.kind === "aux") asked += 1;
      return getRows.call(adapter, query, ctx);
    };
    const grid = createGrid<Payment>({
      adapter,
      getRowId: (row) => row.id,
      querySurface: querySurface(),
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: ["net", "word"], pinned: { start: [], end: [] } },
      } as never,
      totals: totals({ columns: ["net"], by: "currency" }),
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
    await settle();
    expect(grid.getSnapshot().totals).toMatchObject({ status: "ready" });
    expect(formatTotal(grid.getSnapshot().totals!.values.net!)[1]).toBe("GBP 9.90");
    grid.setColumnVisibility("net", true);
    grid.setColumnVisibility("word", true);
    await settle();
    expect(asked).toBe(1);
    grid.destroy();
  });

  it("T-AG-10 a hidden computed column gets another expression: summed again; removed: unavailable", async () => {
    const adapter = new InMemoryAdapter<Payment>({
      rows,
      columns: paymentColumns,
      getRowId: (row) => row.id,
      computedColumns: computeColumns(({ expression }, row) =>
        expression === "fee" ? row.fee : row.amount,
      ),
    });
    const net = (expression: string) => ({ id: "net", expression, dataType: "currency" as const });
    const grid = createGrid<Payment>({
      adapter,
      getRowId: (row) => row.id,
      querySurface: querySurface({ computedColumns: [net("amount")] }),
      totals: totals({ columns: ["net"], by: "currency" }),
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
    const pounds = () => formatTotal(grid.getSnapshot().totals!.values.net ?? null)[1];
    grid.setColumnVisibility("net", false);
    await settle();
    expect(pounds()).toBe("GBP 9.90");
    expect(grid.setComputedColumns([net("fee")]).ok).toBe(true);
    expect(grid.getSnapshot().totals!.status).toBe("loading");
    await settle();
    expect(grid.getSnapshot().totals!.status).toBe("ready");
    expect(pounds()).toBe("GBP 0.30");
    expect(grid.setComputedColumns([]).ok).toBe(true);
    expect(grid.getSnapshot().totals).toMatchObject({ status: "unavailable", values: {} });
    grid.destroy();
  });
});

describe("T-AG-09 the totals belong to the query of the rows", () => {
  it("the old ones are marked until the new ones are here, whichever answer comes first", async () => {
    for (const [rowsMs, totalsMs] of [
      [ROWS_MS, TOTALS_MS],
      [TOTALS_MS, ROWS_MS],
    ] as const) {
      const h = await openPayments(rows);
      Object.assign(h.server, { rowsMs, totalsMs });
      const seen: string[] = [];
      const off = h.grid.subscribe(() => {
        const { totals: own, queryState } = h.grid.getSnapshot();
        const isNew = queryState.kind === "success";
        const text = `${isNew ? "new" : "old"} rows, ${own!.status} ${h.sums()}`;
        if (seen.at(-1) !== text) seen.push(text);
      });
      h.grid.setFilter(inAccount("B"));
      expect(h.state()).toMatchObject({ status: "loading", count: 5 });
      await h.settle();
      off();
      const next = "EUR 5.00,GBP -0.20";
      expect(seen.filter((text) => text.startsWith("old rows, ready"))).toEqual([]);
      expect(seen.at(-1)).toBe(`new rows, ready ${next}`);
      expect(seen.filter((text) => text.includes("ready"))).toHaveLength(1);
      expect(h.state().count).toBe(3);
      h.grid.destroy();
    }
  });

  it("a late answer of an old query is dropped, also when the adapter ignores the abort", async () => {
    const h = await openPayments(rows);
    h.server.ignoresAbort = true;
    h.server.totalsMs = 900;
    h.grid.setFilter(inAccount("A"));
    await h.settle(50);
    h.server.totalsMs = 100;
    h.grid.setFilter(inAccount("B"));
    await h.settle(5_000);
    expect(h.sums()).toBe("EUR 5.00,GBP -0.20");
    h.grid.destroy();
  });

  it("a change that is undone before its answer shows the old totals again, without a request", async () => {
    const h = await openPayments(rows, { isLive: false });
    h.asked();
    h.grid.setFilter(inAccount("A"));
    h.grid.setFilter(undefined);
    await h.settle();
    expect(h.state()).toMatchObject({ status: "ready", count: 5 });
    expect(h.asked()).toBe(0);
    expect(h.sums()).toBe(ALL);
    h.grid.destroy();
  });

  it("a failed request leaves the rows, drops the old sums and can be tried again", async () => {
    const h = await openPayments(rows);
    h.server.failTotals = true;
    h.grid.setFilter(inAccount("A"));
    await h.settle();
    expect(h.state()).toMatchObject({
      status: "error",
      values: {},
      error: { kind: "network" },
    });
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(h.grid.getSnapshot().rows).toHaveLength(2);
    await h.settle(60_000);
    h.asked();
    h.server.failTotals = false;
    h.grid.retry();
    expect(h.state()).toMatchObject({ status: "loading", error: undefined });
    await h.settle();
    expect(h.server.sent).toHaveLength(1); // the rows are not read again
    expect(h.state()).toMatchObject({ status: "ready", count: 2 });
    h.grid.destroy();
  });

  it("back to the query of before a failed one: its totals are asked for again", async () => {
    const h = await openPayments(rows);
    h.server.failTotals = true;
    h.grid.setFilter(inAccount("A"));
    await h.settle();
    h.server.failTotals = false;
    h.grid.setFilter(undefined);
    expect(h.state().status).toBe("loading");
    await h.settle();
    expect(h.sums()).toBe(ALL);
    h.grid.destroy();
  });

  it("rows that fail keep their totals back: no sums of a query without rows", async () => {
    const h = await openPayments(rows);
    h.server.failRows = true;
    h.grid.setFilter(inAccount("A"));
    await h.settle();
    expect(h.state()).toMatchObject({ status: "loading", count: 5 });
    h.server.failRows = false;
    h.grid.retry();
    await h.settle();
    expect(h.state()).toMatchObject({ status: "ready", count: 2 });
    h.grid.destroy();
  });

  it("stop and start: nothing lands while stopped, and the totals are read again", async () => {
    const h = await openPayments(rows);
    h.grid.setFilter(inAccount("A"));
    await h.settle(20);
    h.grid.stop();
    h.asked();
    await h.settle();
    expect(h.state().status).toBe("loading");
    expect(h.server.sent).toEqual([]);
    h.grid.start();
    await h.settle();
    expect(h.asked()).toBe(1);
    expect(h.state()).toMatchObject({ status: "ready", count: 2 });
    // Mounted twice in one task, as React's strict mode does.
    h.grid.stop();
    h.grid.start();
    h.grid.stop();
    h.grid.start();
    await h.settle();
    expect(h.asked()).toBe(1);
    h.grid.destroy();
  });

  it("another adapter: the old sums are gone at once", async () => {
    const h = await openPayments(rows);
    const other = await openPayments([payment("z", { amount: "7.00" })]);
    const seen: string[] = [];
    h.grid.subscribe(() => seen.push(`${h.state().status} ${h.sums()}`));
    h.grid.setAdapter(other.server.adapter());
    expect(h.state()).toMatchObject({ status: "loading", values: {}, count: undefined });
    await h.settle(10);
    other.asked();
    await other.settle();
    await h.settle();
    await other.settle();
    expect(h.sums()).toBe("GBP 7.00");
    h.grid.destroy();
    other.grid.destroy();
  });
});

describe("T-AG-09 live changes", () => {
  it("an amount, an insert and a delete are asked about once; a field that no sum and no filter reads is not", async () => {
    const h = await openPayments(rows);
    h.asked();
    h.server.set("a", { fee: "9.00" });
    await h.settle();
    expect(h.asked()).toBe(0);
    h.server.set("a", { amount: "11.10" });
    expect(h.state().status).toBe("loading");
    await h.settle();
    expect(h.sums()).toBe("EUR 5.00,GBP 10.90,JPY 1200");
    expect(h.asked()).toBe(1);
    h.server.insert(payment("n", { amount: "1.00", currency: "EUR" }));
    h.server.remove("c");
    await h.settle();
    expect(h.sums()).toBe("EUR 6.00,GBP 10.90");
    expect(h.state()).toMatchObject({ status: "ready", count: 5 });
    h.grid.destroy();
  });

  it("an answer from before a change is shown as old, until the next one", async () => {
    const h = await openPayments(rows);
    h.grid.refresh();
    await h.settle(50);
    h.server.set("a", { amount: "20.10" });
    await h.settle(TOTALS_MS);
    expect(h.state().status).toBe("loading");
    await h.settle();
    expect(h.state().status).toBe("ready");
    expect(h.sums()).toBe("EUR 5.00,GBP 19.90,JPY 1200");
    h.grid.destroy();
  });

  it("rows that change places are a push like any other", async () => {
    const h = await openPayments(rows);
    h.asked();
    h.server.move("a", 3);
    await h.settle();
    expect(h.grid.getSnapshot().rows[3]!.rowId).toBe("a");
    expect(h.asked()).toBe(1);
    h.grid.destroy();
  });

  it("a stream of changes asks at most twice a second, moves on, and ends", async () => {
    const h = await openPayments(rows);
    h.asked();
    for (let i = 1; i <= 100; i += 1) {
      h.server.set("a", { amount: `${i}.00` });
      await h.settle(50);
    }
    expect(h.sums()).not.toBe(ALL);
    await h.settle();
    const asked = h.asked();
    expect(asked).toBeGreaterThan(4);
    expect(asked).toBeLessThanOrEqual(12);
    expect(h.sums()).toBe("EUR 5.00,GBP 99.80,JPY 1200");
    await h.settle(60_000);
    expect(h.asked()).toBe(0);
    h.grid.destroy();
  });

  const held = { grid: { live: deferredLive() } };

  it("what waits is not in the totals until it is applied", async () => {
    const h = await openPayments(rows, held);
    h.asked();
    h.server.set("a", { amount: "20.10" });
    h.server.insert(payment("n", { amount: "1.00" }));
    await h.settle();
    expect(h.asked()).toBe(0);
    expect(h.state()).toMatchObject({ status: "ready", count: 5 });
    expect(h.sums()).toBe(ALL);
    // A sort reads the rows again, with what waited: so do the totals.
    await h.grid.applyPending();
    await h.settle();
    expect(h.asked()).toBe(1);
    expect(h.state()).toMatchObject({ status: "ready", count: 6 });
    expect(h.sums()).toBe("EUR 5.00,GBP 20.90,JPY 1200");
    h.grid.destroy();
  });

  it("a query change with changes waiting: one request, and it has them like the rows", async () => {
    const h = await openPayments(rows, held);
    h.server.set("a", { amount: "20.10" });
    await h.settle();
    h.asked();
    h.grid.setFilter(inAccount("A"));
    await h.settle();
    expect(h.grid.getSnapshot().live!.stale).toBe(false);
    expect(h.sums()).toBe("GBP 20.10,JPY 1200");
    expect(h.asked()).toBe(1);
    h.grid.destroy();
  });

  it("a sort takes the waiting changes into the list, and the totals follow", async () => {
    const h = await openPayments(rows, held);
    h.server.set("a", { amount: "20.10" });
    await h.settle();
    h.grid.setSort([{ field: "amount", direction: "asc" }]);
    await h.settle();
    expect(h.grid.getSnapshot().live!.stale).toBe(false);
    expect(h.grid.getCellValue("a", "amount")).toBe("20.10");
    expect(h.sums()).toBe("EUR 5.00,GBP 19.90,JPY 1200");
    h.grid.destroy();
  });

  it("an answer that may have a change which waits is not shown; the apply asks again", async () => {
    const h = await openPayments(rows, held);
    h.grid.setFilter(inAccount("A"));
    await h.settle(ROWS_MS + 40); // the rows are here, the totals are on their way
    h.server.set("a", { amount: "20.10" });
    await h.settle();
    expect(h.grid.getSnapshot().live!.stale).toBe(true);
    expect(h.state()).toMatchObject({ status: "unavailable", values: {} });
    await h.grid.applyPending();
    await h.settle();
    expect(h.state().status).toBe("ready");
    expect(h.sums()).toBe("GBP 20.10,JPY 1200");
    h.grid.destroy();
  });

  it("a refresh that fails with changes waiting shows no newer totals than the list", async () => {
    const h = await openPayments(rows, held);
    h.server.set("a", { amount: "20.10" });
    await h.settle();
    h.server.failRows = true;
    h.grid.refresh();
    await h.settle();
    expect(h.grid.getSnapshot().live!.stale).toBe(true);
    expect(h.sums()).toBe(ALL);
    h.server.failRows = false;
    h.grid.retry();
    await h.settle();
    expect(h.state().status).toBe("ready");
    expect(h.sums()).toBe("EUR 5.00,GBP 19.90,JPY 1200");
    h.grid.destroy();
  });

  it("trying again while changes wait: no request whose answer could not be shown", async () => {
    const h = await openPayments(rows, held);
    h.server.failTotals = true;
    h.grid.setFilter(inAccount("A"));
    await h.settle();
    h.server.failTotals = false;
    h.server.set("a", { amount: "20.10" });
    await h.settle();
    expect(h.state().status).toBe("error");
    h.asked();
    h.grid.retry();
    await h.settle();
    expect(h.asked()).toBe(0);
    expect(h.state().status).toBe("unavailable");
    void h.grid.applyPending();
    await h.settle();
    expect(h.sums()).toBe("GBP 20.10,JPY 1200");
    h.grid.destroy();
  });

  it("another spec while changes wait asks for nothing until the apply", async () => {
    const h = await openPayments(rows, held);
    h.server.set("a", { amount: "20.10" });
    await h.settle();
    h.asked();
    h.grid.setTotals({ columns: ["fee"], by: "currency" });
    await h.settle();
    expect(h.asked()).toBe(0);
    expect(h.state().status).toBe("unavailable");
    await h.grid.applyPending();
    await h.settle();
    expect(h.sums("fee")).toBe("EUR 0.10,GBP 0.30,JPY 0.10");
    h.grid.destroy();
  });
});

describe("setTotals", () => {
  it("needs the option, checks the columns, and an equal spec is no change", async () => {
    const without = await openPayments(rows, { grid: { totals: undefined as never } });
    expect(without.grid.setTotals({ columns: ["amount"] })).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    expect(without.grid.getSnapshot().totals).toBeUndefined();
    without.grid.destroy();

    const h = await openPayments(rows);
    h.asked();
    expect(h.grid.setTotals({ columns: ["amount"], by: "currency" }).ok).toBe(true);
    expect(h.grid.setTotals({ columns: ["nope"] })).toMatchObject({ ok: false });
    await h.settle();
    expect(h.server.sent).toEqual([]);
    h.grid.setTotals({ columns: ["amount", "fee"], by: "currency" });
    await h.settle();
    expect(h.server.sent).toHaveLength(1); // the totals only, no rows
    expect(h.sums("fee")).toBe("EUR 0.10,GBP 0.30,JPY 0.10");
    h.grid.setTotals(undefined);
    expect(h.state()).toMatchObject({ status: "idle", columns: [], values: {} });
    h.grid.destroy();
    expect(h.grid.setTotals({ columns: ["amount"] })).toMatchObject({ ok: false });
  });

  it("a wrong column of the option is an error at creation", () => {
    const adapter = new InMemoryAdapter({
      rows,
      columns: paymentColumns,
      getRowId: (row: Payment) => row.id,
    });
    expect(() =>
      createGrid({
        adapter,
        getRowId: (row) => row.id,
        totals: totals({ columns: ["nope"] }),
        enabled: false,
      }),
    ).toThrow(/nope/);
  });
});

describe("formatTotal", () => {
  const of = (dimension: string | null, value: string | number | null) =>
    ({ dimension, value }) as never;
  it("T-AG-01 T-AG-05 one line per currency in order, JPY without decimals, U+2212, exact", () => {
    expect(
      formatTotal([of("JPY", "-1200"), of("GBP", "90071992547409931234.5"), of("EUR", null)]),
    ).toEqual(["EUR –", "GBP 90,071,992,547,409,931,234.50", "JPY \u22121,200"]);
    expect(formatTotal([of("GBP", "-0.5")])).toEqual(["\u22120.50"]);
    expect(formatTotal([])).toEqual(["–"]);
    expect(formatTotal(null)).toEqual(["–"]);
  });
  it("T-AG-13 a server that sends an empty text or NaN for a sum: not known", () => {
    expect(formatTotal([of("GBP", ""), of("EUR", Number.NaN)])).toEqual([
      "EUR not known",
      "GBP not known",
    ]);
    expect(formatTotal(Number.NaN)).toEqual(["not known"]);
    expect(formatTotal("" as never)).toEqual(["not known"]);
  });
  it("one kind of digits, also after the decimal separator", () => {
    for (const locale of ["ar-EG", "fa-IR", "de-DE", "en-IN"]) {
      const usual = new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(1234567.89);
      expect(formatTotal([of("GBP", "1234567.89")], { locale })).toEqual([usual]);
    }
  });
  it("plain numbers, other dimensions, no currency and another locale", () => {
    expect(formatTotal(-1234.5)).toEqual(["\u22121,234.5"]);
    expect(formatTotal([of("open", "3"), of(null, "4")])).toEqual(["open 3", "– 4"]);
    expect(formatTotal([of("open", 3), of(null, 4)], { emptyLabel: "(empty)" })[1]).toBe(
      "(empty) 4",
    );
    expect(formatTotal([of("EUR", "1234.5")], { locale: "de-DE" })).toEqual(["1.234,50"]);
    expect(
      formatTotal([
        { dimension: "bank", dimensions: ["bank", "JPY"], value: "5" },
        { dimension: "bank", dimensions: ["bank", "EUR"], value: "5" },
      ] as never),
    ).toEqual(["bank EUR 5.00", "bank JPY 5"]);
  });
});
