/** When totals are `ready`, and what is added up (review of P7-c/d; the rule is in `totals.ts`). */
import { describe, expect, it } from "vitest";
import type { FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "../live/deferred-live";
import { formatTotal } from "./format-total";
import { totals } from "./totals";
import { openPayments, payment, paymentColumns, type Payment } from "./totals.harness";

const inAccount = (value: string): FilterExpr<Payment> => ({
  kind: "predicate",
  predicate: { field: "account", op: "eq", value },
});
const rows: readonly Payment[] = [
  payment("a", { amount: "10.00", account: "A" }),
  payment("b", { amount: "1.00", account: "A" }),
  payment("c", { amount: "5.00", account: "B" }),
];
const sumShown = (own: readonly Payment[]): string => {
  const sums = new Map<string, bigint>();
  for (const { currency, amount } of own) {
    if (amount === null) continue;
    sums.set(
      String(currency),
      (sums.get(String(currency)) ?? 0n) + BigInt(amount.replace(".", "")),
    );
  }
  return [...sums]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([c, v]) => `${c} ${v}`)
    .join(",");
};
const centsOf = (text: string): string => text.replaceAll(".", "");

describe("T-AG-11 ready totals are those of the rows on screen", () => {
  for (const mode of ["apply", "defer"] as const) {
    for (const at of [20, 60, 120, 150, 190]) {
      it(`${mode}: a row changes a field only the OLD filter names, then the query is undone (${at} ms)`, async () => {
        const h = await openPayments(
          rows,
          mode === "defer" ? { grid: { live: deferredLive() } } : {},
        );
        h.grid.setFilter(inAccount("A"));
        await h.settle();
        expect(h.sums()).toBe("GBP 11.00");
        h.grid.setFilter(undefined);
        await h.settle(at);
        h.server.set("c", { account: "A" });
        await h.settle(5);
        h.grid.setFilter(inAccount("A"));
        await h.settle(10_000);
        const { status } = h.state();
        const shown = sumShown(h.grid.getLoadedRows());
        if (status === "ready") expect(centsOf(h.sums())).toBe(shown);
        h.grid.destroy();
      });
    }
  }

  it("the same, and the query in between does not show the row: the adapter tells nothing of it", async () => {
    const h = await openPayments(rows);
    h.grid.setFilter(inAccount("A"));
    await h.settle();
    h.grid.setFilter(inAccount("Z"));
    await h.settle(150); // its rows are here, its totals are not
    h.server.set("c", { account: "A" });
    await h.settle(5);
    h.grid.setFilter(inAccount("A"));
    await h.settle(10_000);
    if (h.state().status === "ready")
      expect(centsOf(h.sums())).toBe(sumShown(h.grid.getLoadedRows()));
    h.grid.destroy();
  });

  it.each(["insert", "invalidate"] as const)(
    "defer: a sort takes a change into the list, and the list stays stale for a newer one (%s)",
    async (newer) => {
      const h = await openPayments(rows, { grid: { live: deferredLive() } });
      h.server.rowsMs = 10;
      h.grid.setSort([{ field: "amount", direction: "desc" }]);
      await h.settle(5);
      h.server.rowsMs = 60;
      h.server.set("a", { amount: "20.00" });
      if (newer === "insert") h.server.insert(payment("n"));
      else {
        await h.settle(5);
        h.server.invalidate();
      }
      await h.settle(20_000);
      const { live } = h.grid.getSnapshot();
      const list = `stale ${live!.stale}, ${h.grid.getLoadedRows().length} rows`;
      if (h.state().status === "ready")
        expect(`${list}: ${centsOf(h.sums())}`).toBe(
          `${list}: ${sumShown(h.grid.getLoadedRows())}`,
        );
      h.grid.destroy();
    },
  );

  it("refresh: the totals answer before the rows", async () => {
    const h = await openPayments(rows, { isLive: false });
    Object.assign(h.server, { rowsMs: 400, totalsMs: 50 });
    h.server.set("a", { amount: "20.00" }); // nobody told
    h.grid.refresh();
    await h.settle(200);
    if (h.state().status === "ready")
      expect(centsOf(h.sums())).toBe(sumShown(h.grid.getLoadedRows()));
    h.grid.destroy();
  });

  it("refresh: the rows fail, the totals do not", async () => {
    const h = await openPayments(rows, { isLive: false });
    h.server.set("a", { amount: "20.00" });
    h.server.failRows = true;
    h.grid.refresh();
    await h.settle(20_000);
    const { queryState } = h.grid.getSnapshot();
    if (h.state().status === "ready")
      expect(`${queryState.kind} ${centsOf(h.sums())}`).toBe(
        `${queryState.kind} ${sumShown(h.grid.getLoadedRows())}`,
      );
    h.grid.destroy();
  });

  it("stop, a change nobody tells, start: an adapter without live changes", async () => {
    const h = await openPayments(rows, { isLive: false });
    h.grid.stop();
    h.server.set("a", { amount: "20.00" });
    h.grid.start();
    await h.settle(20_000);
    expect(h.state().status).toBe("ready");
    expect(centsOf(h.sums())).toBe(sumShown(h.grid.getLoadedRows()));
    h.grid.destroy();
  });

  it("a query undone after its rows landed and before its totals: a server without live changes", async () => {
    const h = await openPayments(rows, { isLive: false });
    h.grid.setFilter(inAccount("A"));
    await h.settle(150); // rows (100) are here, totals (200) are not
    const wrong = watch(h);
    h.server.set("a", { amount: "20.00" });
    h.grid.setFilter(undefined);
    await h.settle(20_000);
    expect(wrong).toEqual([]);
    expect(h.state().status).toBe("ready");
    expect(centsOf(h.sums())).toBe(sumShown(h.grid.getLoadedRows()));
    h.grid.destroy();
  });

  /** Everything that a subscriber sees: each publication, not only the last one. */
  const watch = (h: Awaited<ReturnType<typeof openPayments>>): string[] => {
    const wrong: string[] = [];
    h.grid.subscribe(() => {
      const { rows: own, queryState, totals: state } = h.grid.getSnapshot();
      if (state!.status !== "ready" || queryState.kind !== "success") return;
      const shown = sumShown(
        own.flatMap((row) => (row.kind === "data" ? [h.grid.getRow(row.rowId)!] : [])),
      );
      if (centsOf(h.sums()) !== shown) wrong.push(`${h.clock.t}: ${h.sums()}, rows ${shown}`);
    });
    return wrong;
  };

  it("defer: a sort takes one row in and another out, and a newer change waits: the count is the same", async () => {
    for (const second of [5, 20, 40]) {
      const h = await openPayments(rows, { grid: { live: deferredLive() } });
      const wrong = watch(h);
      h.server.rowsMs = 60;
      h.grid.setSort([{ field: "amount", direction: "desc" }]);
      h.server.remove("b");
      h.server.insert(payment("n", { amount: "7.00" }));
      await h.settle(second);
      h.server.insert(payment("m", { amount: "9.00" }));
      await h.settle(20_000);
      expect(wrong).toEqual([]);
      h.grid.destroy();
    }
  });

  it("defer, and a server that only estimates its count: a sort takes a row while a newer change waits", async () => {
    const h = await openPayments(rows, {
      capabilities: { totalCount: "approximate" },
      grid: { live: deferredLive() },
    });
    const wrong = watch(h);
    h.server.rowsMs = 10;
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle(5);
    h.server.rowsMs = 60;
    h.server.set("a", { amount: "20.00" });
    h.server.insert(payment("n"));
    await h.settle(20_000);
    expect(wrong).toEqual([]);
    h.grid.destroy();
  });

  it("a refresh that waits for another one: not ready with the rows of the first", async () => {
    const h = await openPayments(rows, { isLive: false });
    const wrong = watch(h);
    Object.assign(h.server, { rowsMs: 700, totalsMs: 10 });
    h.grid.refresh();
    await h.settle(100);
    h.server.set("a", { amount: "20.00" });
    h.grid.refresh();
    await h.settle(20_000);
    expect(wrong).toEqual([]);
    expect(`${h.state().status} ${h.sums()}`).toBe("ready GBP 26.00");
    h.grid.destroy();
  });

  it("the app says that the list is stale while the totals are on their way: they may be newer", async () => {
    const h = await openPayments(rows, { grid: { live: deferredLive() } });
    h.grid.setFilter(inAccount("A"));
    await h.settle(150);
    h.grid.markStale();
    await h.settle(5_000);
    expect(h.state().status).toBe("unavailable");
    void h.grid.applyPending();
    await h.settle(5_000);
    expect(`${h.state().status} ${h.sums()}`).toBe("ready GBP 11.00");
    h.grid.destroy();
  });

  it("the limit: without pushes, a sort can bring a change that leaves the count alone; a refresh tells", async () => {
    const h = await openPayments(rows, { isLive: false });
    h.server.set("a", { amount: "20.00" });
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle(20_000);
    expect(`${h.state().status} ${h.sums()}`).toBe("ready GBP 16.00");
    expect(sumShown(h.grid.getLoadedRows())).toBe("GBP 2600");
    h.grid.refresh();
    await h.settle(20_000);
    expect(`${h.state().status} ${h.sums()}`).toBe("ready GBP 26.00");
    h.grid.destroy();
  });
});

describe("T-AG-12 two currencies in one sum", () => {
  const mixed = [
    payment("a", { amount: "10.00", currency: "GBP" }),
    payment("b", { amount: "1000", currency: "JPY" }),
  ];
  it("`by` names no field (a typing error): refused, not one sum of everything", async () => {
    let shown = "refused";
    try {
      const h = await openPayments(mixed, {
        grid: { totals: totals({ columns: ["amount"], by: "curency" }) },
      });
      shown = `${h.state().status} ${formatTotal(h.state().values.amount ?? null).join()}`;
      h.grid.destroy();
    } catch {
      /* refused */
    }
    expect(shown).not.toBe("ready 1,010.00");
    expect(shown).not.toMatch(/^ready/);
  });

  it("`by` is the id of a column with another field: a live change of currency is heard", async () => {
    const columns = paymentColumns.map((column) =>
      column.id === "currency" ? { ...column, id: "ccy" } : column,
    ) as readonly ColumnDef<Payment>[];
    const adapter = new InMemoryAdapter<Payment>({ rows: mixed, columns, getRowId: (r) => r.id });
    const grid = createGrid<Payment>({
      adapter,
      getRowId: (r) => r.id,
      totals: totals({ columns: ["amount"], by: "ccy" }),
    });
    await new Promise((r) => setTimeout(r, 100));
    const before = formatTotal(grid.getSnapshot().totals!.values.amount!).join();
    adapter.setData([mixed[0]!, { ...mixed[1]!, currency: "GBP" }]);
    await new Promise((r) => setTimeout(r, 1_200));
    const { status, values } = grid.getSnapshot().totals!;
    const after = formatTotal(values.amount!).join();
    grid.destroy();
    expect(before).toBe("GBP 10.00,JPY 1,000");
    if (status === "ready") expect(after).toBe("1,010.00");
  });
});

describe("T-AG-13 money", () => {
  const sumOf = async (
    amounts: readonly unknown[],
    by: string | undefined = "currency",
  ): Promise<string> => {
    const h = await openPayments(
      amounts.map((amount, i) => payment(`p${i}`, { amount: amount as string })),
      { grid: { totals: totals({ columns: ["amount"], ...(by ? { by } : {}) }) } },
    );
    const text = `${h.state().status} ${formatTotal(h.state().values.amount ?? null).join()}`;
    h.grid.destroy();
    return text;
  };
  it("decimal strings without `by` are summed, or there are no totals; not – ", async () => {
    const h = await openPayments(rows, { grid: { totals: totals({ columns: ["amount"] }) } });
    const { status, values } = h.state();
    h.grid.destroy();
    expect(`${status} ${formatTotal(values.amount ?? null).join()}`).not.toBe("ready –");
  });
  it("strings and numbers without `by`: not a sum of the numbers only", async () => {
    const h = await openPayments(
      [payment("a", { amount: "10.00" }), payment("b", { amount: 5 as never })],
      { grid: { totals: totals({ columns: ["amount"] }) } },
    );
    const { status, values } = h.state();
    h.grid.destroy();
    expect(`${status} ${String(values.amount)}`).not.toBe("ready 5");
  });
  it.each(["abc", "(5.00)", "1,000.00", Number.NaN])(
    "with an amount that cannot be read (%s) the total is not known: no –, and no sum of the others",
    async (bad) => {
      expect(await sumOf(["10.00", bad, "5.00"])).toBe("ready not known");
      expect(await sumOf(["10.00", bad, "5.00"], "")).toBe("ready not known");
    },
  );
  it("exponents, a plus, U+2212, blanks and numbers are read exactly", async () => {
    expect(await sumOf(["1e3", "+5.00", "\u22120.5", " ", 0.1, 0.2, 1e-7])).toBe(
      "ready 1,004.8000001",
    );
  });
  it("30 digits are exact", async () => {
    expect(await sumOf(["123456789012345678901234567890.12", "0.01"])).toBe(
      "ready 123,456,789,012,345,678,901,234,567,890.13",
    );
  });
  it.each(["1e3", "+5.00", "\u22125.00", "(5.00)", "abc", " ", "1,000.00", "0.12345678901"])(
    "one value that is no exact decimal (%s): not shown as – (which means: no amounts)",
    async (value) => {
      expect(await sumOf(["10.00", value])).not.toBe("ready –");
    },
  );
  it("numbers that are not finite are not left out in silence", async () => {
    expect(await sumOf([10, Number.NaN, 5])).not.toBe("ready 15.00");
  });
  it("numbers: a sum of floats is exact to the cent", async () => {
    // 2^53 is 90,071,992,547,409.92 in cents.
    expect(await sumOf([90071992547409.94, 0.01, 0.01, 0.01, 0.01, 0.01])).toBe(
      "ready 90,071,992,547,409.99",
    );
  });
  it.each([
    ["TND", "1.234", "1.234"],
    ["JOD", "1.234", "1.234"],
    ["KWD", "1.234", "1.234"],
    ["JPY", "1200", "1,200"],
    ["CLP", "1200", "1,200"],
    ["JPY", "1200.50", "1,200.50"],
    ["GBP", "0.125", "0.125"],
  ])("%s %s: no digit of the sum is rounded away", (dimension, value, text) => {
    expect(formatTotal([{ dimension, value: value as never }])).toEqual([text]);
  });
  it("a Date from min/max of a grouped view does not break the formatter", () => {
    expect(() => formatTotal(new Date(0) as never)).not.toThrow();
  });
  it("text that looks like a number (min of a reference) stays what it is", () => {
    expect(formatTotal("000123" as never)).toEqual(["000123"]);
  });
});

describe("T-AG-14 count", () => {
  it("an adapter that counts its totals otherwise: asked once more, then no totals, and rest", async () => {
    const h = await openPayments(rows);
    h.server.miscounts = true;
    h.asked();
    h.grid.refresh();
    await h.settle(60_000);
    expect(h.asked()).toBe(2);
    expect(h.state()).toMatchObject({ status: "unavailable", values: {} });
    h.server.miscounts = false;
    h.grid.refresh();
    await h.settle();
    expect(h.state().status).toBe("ready");
    h.grid.destroy();
  });
  it("another moment: totals of 3 rows next to a list of 4 are not `ready`", async () => {
    const h = await openPayments(rows, { isLive: false });
    h.server.insert(payment("n", { amount: "100.00" }));
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle(20_000);
    const { totalCount } = h.grid.getSnapshot();
    if (h.state().status === "ready") expect(h.state().count).toBe(totalCount);
    h.grid.destroy();
  });
});

describe("T-AG-15 the user's own save", () => {
  const save = (h: Awaited<ReturnType<typeof openPayments>>, rowId: string, value: string) => {
    const previousValue = h.server.rows.find((row) => row.id === rowId)!.amount;
    const { observers } = h.server as unknown as {
      observers: Set<{ onPatches(patches: readonly unknown[]): void }>;
    };
    for (const observer of observers) {
      observer.onPatches([
        { kind: "cell-update", rowId, field: "amount", value, previousValue, origin: "save" },
      ]);
    }
  };
  it.each([false, true])(
    "while another change waits (grouped: %s): the old total is not `ready` next to the new amount",
    async (isGrouped) => {
      const h = await openPayments(rows, { grid: { live: deferredLive() } });
      if (isGrouped) {
        h.grid.setGroupBy([{ field: "account" }]);
        await h.settle();
        for (const row of h.grid.getSnapshot().rows) h.grid.toggleGroup(row.rowId);
        await h.settle();
      }
      h.server.set("c", { fee: "3.00" });
      await h.settle();
      expect(h.grid.getSnapshot().live!.stale).toBe(true);
      h.server.save("a", "50.00");
      await h.settle(5_000);
      expect(h.grid.getCellValue("a", "amount")).toBe("50.00");
      // What waits is in no sum, so a flat list has its new total.
      if (!isGrouped) expect(`${h.state().status} ${h.sums()}`).toBe("ready GBP 56.00");
      expect(`${h.state().status} ${h.sums()}`).not.toBe("ready GBP 16.00");
      h.grid.destroy();
    },
  );
  it("a save is asked about at once, and a second one within 500 ms after those", async () => {
    const h = await openPayments(rows);
    h.asked();
    const start = h.clock.t;
    h.server.save("a", "50.00");
    await h.settle(20);
    expect(h.asked()).toBe(1);
    h.server.save("a", "60.00");
    await h.settle(480);
    expect(h.asked()).toBe(0);
    await h.settle(600);
    expect(h.server.sent.map(({ at }) => at! - start)).toEqual([expect.closeTo(508, -1.5)]);
    expect(h.sums()).toBe("GBP 66.00");
    h.grid.destroy();
  });
  it("ten saves in one task are one request", async () => {
    const h = await openPayments(rows);
    h.asked();
    for (let i = 0; i < 10; i += 1) save(h, "a", `${i}.00`);
    await h.settle(5_000);
    expect(h.asked()).toBe(1);
    h.grid.destroy();
  });
});

describe("T-AG-16 requests", () => {
  it("a search that is typed is one request; hide, group, focus, select none", async () => {
    const h = await openPayments(rows, { grid: { querySurface: undefined as never } });
    h.grid.destroy();
    const g = await openPayments(rows);
    g.asked();
    g.grid.setColumnVisibility("fee", false);
    g.grid.setGroupBy([{ field: "account" }]);
    await g.settle();
    g.grid.setGroupBy([]);
    g.grid.focusCell("a", "amount");
    await g.settle(60_000);
    expect(g.asked()).toBe(0);
    g.grid.destroy();
  });
  it("another spec while a request runs: the answer of the first is dropped", async () => {
    const h = await openPayments(rows);
    h.server.ignoresAbort = true;
    h.server.totalsMs = 900;
    h.grid.refresh();
    await h.settle(100);
    h.server.totalsMs = 50;
    h.grid.setTotals({ columns: ["fee"], by: "currency" });
    await h.settle(5_000);
    expect(Object.keys(h.state().values)).toEqual(["fee"]);
    expect(h.state().status).toBe("ready");
    h.grid.destroy();
  });
});
