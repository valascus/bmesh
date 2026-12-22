/** INV-6 for rows that the filter of a select-all hides, or that the grid does not know. */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ExportRequest } from "../adapter/export-request";
import { materialiseSelection } from "./materialise";
import { byCcy, ccyKey, eq, ids, makeRows, setup, type Row } from "./selection-server.harness";
import { toggleGroupSelection } from "./group-selection";
import { selectRange } from "./range-resolver";
import { scopedSelection } from "./selection-store";

type Setup = ReturnType<typeof setup>;

const idsOf = (rows: readonly { id: string }[]) => rows.map((row) => row.id).sort();
const action = async (t: Setup): Promise<readonly string[]> => {
  const pending = materialiseSelection(t.grid, { limit: 1000 });
  await t.drain();
  const result = await pending;
  if (result.status !== "ready") throw new Error(result.status);
  expect(new Set(idsOf(result.rows)).size).toBe(result.rows.length);
  return idsOf(result.rows);
};
/** 40 rows, 10 of EUR (r1, r5, …), all of which are selected. */
const filtered = async (
  options: Parameters<typeof setup>[0] = {},
  tweak: (a: Adapter<Row>) => Adapter<Row> = (a) => a,
  n = 40,
) => {
  const t = setup(options, tweak, makeRows(n));
  await t.drain();
  t.grid.setFilter(eq("ccy", "EUR"));
  await t.drain();
  expect(t.grid.selectAllMatching().ok).toBe(true);
  await t.drain();
  return t;
};
const eur = (t: Setup) => t.rows().filter((row) => row.ccy === "EUR");

describe("T-SL-80 a row besides a filtered select-all (INV-6)", () => {
  it("selectRows on a hidden row records it, the action gets it, deselectRows takes it out", async () => {
    const t = await filtered();
    t.grid.selectRows(["r0"]);
    expect(ids(t.grid)).toEqual(["r0"]);
    expect(t.grid.isRowSelected("r0")).toBe(true);
    expect(t.grid.getSelectionCount().precision).toBe("approximate");
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 11, precision: "exact" });
    expect(await action(t)).toEqual(idsOf([...eur(t), { id: "r0" }]));

    t.grid.deselectRows(["r0"]);
    expect(ids(t.grid)).toEqual([]);
    expect(t.grid.isRowSelected("r0")).toBe(false);
    expect(t.grid.getSelectionCount().precision).toBe("approximate");
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 10, precision: "exact" });
    expect(await action(t)).toEqual(idsOf(eur(t)));
  });

  it("a row that is not loaded and matches as well counts and arrives once", async () => {
    const t = await filtered({}, (a) => a, 2000);
    expect(t.grid.getRow("r1997")).toBeUndefined(); // EUR
    t.grid.selectRows(["r1997"]);
    expect(ids(t.grid)).toEqual(["r1997"]);
    expect(t.grid.getSelectionCount().precision).toBe("approximate");
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 500, precision: "exact" });
    expect(await action(t)).toHaveLength(500);
    t.grid.deselectRows(["r1997"]);
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 499, precision: "exact" });
    expect(await action(t)).not.toContain("r1997");
  });

  it("without a server that counts, the count stays approximate", async () => {
    const t = await filtered({}, ({ countSelection: _, ...a }) => a);
    t.grid.selectRows(["r0"]);
    await t.drain();
    expect(t.grid.getSelectionCount().precision).toBe("approximate");
  });

  it("a hidden row of a ticked group is recorded too", async () => {
    const t = setup({}, (a) => a, makeRows(40));
    t.grid.setGroupBy(byCcy);
    t.grid.setFilter(eq("side", "bank"));
    await t.drain();
    const group = t.grid
      .getSnapshot()
      .rows.find((r) => r.kind === "group" && r.group.key === "GBP");
    toggleGroupSelection(t.grid, group!.rowId);
    // GBP and bank, not loaded; EUR and ledger, hidden.
    t.grid.selectRows(["r4", "r1"]);
    await t.drain();
    expect(t.grid.getSelection().rules.has(ccyKey("GBP"))).toBe(true);
    expect(await action(t)).toEqual(
      idsOf(t.rows().filter((r) => (r.ccy === "GBP" && r.side === "bank") || r.id === "r1")),
    );
    expect(t.grid.getSelectionCount()).toEqual({ value: 11, precision: "exact" });
  });

  it("a loaded row that is unticked and ticked again costs no request and leaves no trace", async () => {
    const t = await filtered();
    const before = t.log.length;
    t.grid.deselectRows(["r1"]);
    t.grid.selectRows(["r1"]);
    await t.drain();
    expect(t.log.length).toBe(before);
    expect(ids(t.grid)).toEqual([]);
    expect(t.grid.getSelectionCount()).toEqual({ value: 10, precision: "exact" });
  });

  it("the core export has it", async () => {
    const sent: ExportRequest<Row>[] = [];
    const t = await filtered({}, (a) => ({
      ...a,
      capabilities: { ...a.capabilities, exportSelectionFilter: true },
      exportRows: (r, ctx) => {
        sent.push(r);
        return a.exportRows!(r, ctx);
      },
    }));
    t.grid.selectRows(["r0"]);
    const file = await t.grid.exportData({ format: "csv", scope: "selection" });
    const lines = file.ok ? String(file.value.content).trim().split("\n").slice(1) : [];
    expect(lines.map((line) => line.split(",")[0]).sort()).toEqual(
      idsOf([...eur(t), { id: "r0" }]),
    );
    expect(sent[0]!.selectionFilter).toBeDefined();
  });
});

describe("T-SL-81 a row that does not match the select-all is not selected (INV-6)", () => {
  for (const kind of ["cell-update", "row-update"] as const)
    it(`one that a ${kind} moved out of the filter, until it is ticked`, async () => {
      const t = await filtered();
      const previousRow = t.rows()[5]!;
      const row = { ...previousRow, ccy: "GBP" };
      t.change("r5", { ccy: "GBP" });
      t.patch(
        kind === "cell-update"
          ? { kind, rowId: "r5", field: "ccy", value: "GBP", previousValue: "EUR" }
          : { kind, rowId: "r5", row, previousRow },
      );
      await t.drain();
      // It stays on screen until the next refresh.
      expect(t.grid.getSnapshot().rows.map((r) => r.rowId)).toContain("r5");
      expect(t.grid.isRowSelected("r5")).toBe(false);
      expect(t.grid.isRowSelected("r9")).toBe(true);
      expect(await action(t)).toEqual(idsOf(eur(t)));
      expect(t.grid.getSelectionCount()).toEqual({ value: 9, precision: "exact" });

      t.grid.selectRows(["r5"]);
      expect(t.grid.isRowSelected("r5")).toBe(true);
      expect(await action(t)).toEqual(idsOf([...eur(t), { id: "r5" }]));
      await t.drain();
      expect(t.grid.getSelectionCount()).toEqual({ value: 10, precision: "exact" });
    });

  it("one that was moved out before everything was selected", async () => {
    const t = setup({}, (a) => a, makeRows(40));
    t.grid.setFilter(eq("ccy", "EUR"));
    await t.drain();
    t.change("r5", { ccy: "GBP" });
    t.patch({ kind: "cell-update", rowId: "r5", field: "ccy", value: "GBP", previousValue: "EUR" });
    await t.drain();
    t.grid.selectAllMatching();
    await t.drain();
    expect(t.grid.isRowSelected("r5")).toBe(false);
    // And it comes back.
    t.change("r5", { ccy: "EUR" });
    t.patch({ kind: "cell-update", rowId: "r5", field: "ccy", value: "EUR", previousValue: "GBP" });
    await t.drain();
    expect(t.grid.isRowSelected("r5")).toBe(true);
    expect(await action(t)).toEqual(idsOf(eur(t)));
  });

  it("a patch that keeps it in the filter changes nothing", async () => {
    const t = await filtered();
    t.change("r5", { amount: "7" });
    t.patch({
      kind: "cell-update",
      rowId: "r5",
      field: "amount",
      value: "7",
      previousValue: "5.10",
    });
    await t.drain();
    expect(t.grid.isRowSelected("r5")).toBe(true);
    expect(t.log.filter((op) => op === "matches")).toEqual([]);
  });

  it("pinned rows: those of the query are selected, the others are not", async () => {
    const rows = makeRows(40);
    const pinnedTop = [{ ...rows[0]!, id: "total" }, rows[4]!, rows[1]!];
    const t = await filtered({ pinnedTop });
    const marks = () => ["total", "r4", "r1"].map(t.grid.isRowSelected);
    expect(marks()).toEqual([false, false, true]);
    expect(await action(t)).toEqual(idsOf(eur(t)));
    t.grid.selectRows(["r4"]);
    expect(marks()).toEqual([false, true, true]);
    expect(await action(t)).toEqual(idsOf([...eur(t), { id: "r4" }]));
    // A refresh does not tick them in between.
    t.grid.deselectRows(["r4"]);
    t.hold("rows");
    void t.grid.refresh();
    await t.drain(2);
    expect(marks()).toEqual([false, false, true]);
    t.release("rows");
    await t.drain();
    expect(marks()).toEqual([false, false, true]);
  });

  it("asks again when the request fails", async () => {
    let fail = true;
    const t = await filtered({}, (a) => ({
      ...a,
      getRows: async (q, ctx) =>
        fail && ctx?.reason?.kind === "aux" && ctx.reason.op === "matches"
          ? { ok: false, error: { kind: "network", message: "down", retryable: true } }
          : a.getRows(q, ctx),
    }));
    t.change("r5", { ccy: "GBP" });
    t.patch({ kind: "cell-update", rowId: "r5", field: "ccy", value: "GBP", previousValue: "EUR" });
    await t.drain();
    expect(t.grid.isRowSelected("r5")).toBe(true); // nothing tells
    fail = false;
    await t.drain(60);
    expect(t.grid.isRowSelected("r5")).toBe(false);
  });

  const moveOut = (t: Setup, id: string): void => {
    t.change(id, { ccy: "GBP" });
    t.patch({
      kind: "cell-update",
      rowId: id,
      field: "ccy",
      value: "GBP",
      previousValue: "EUR",
    });
  };
  const moveBack = (t: Setup, id: string): void => {
    t.change(id, { ccy: "EUR" });
    t.patch({
      kind: "cell-update",
      rowId: id,
      field: "ccy",
      value: "EUR",
      previousValue: "GBP",
    });
  };

  it("a range over a row that was moved out has it", async () => {
    const t = await filtered();
    moveOut(t, "r5");
    await t.drain();
    t.grid.deselectRows(["r9", "r1"]); // the anchor is r1, and r9 is ticked
    const range = selectRange(t.grid, "r9");
    await t.drain();
    await range;
    expect(ids(t.grid)).toEqual(["r5"]);
    expect(await action(t)).toEqual(idsOf([...eur(t), { id: "r5" }]));
  });

  it("an answer from before the next patch is not taken", async () => {
    const t = await filtered();
    t.hold("matches");
    moveOut(t, "r5");
    await t.drain();
    moveBack(t, "r5");
    t.scheduler.tick();
    t.release("matches");
    t.hold("matches"); // the next one is slow
    await t.drain(1);
    expect(t.grid.isRowSelected("r5")).toBe(true);
    t.release("matches");
    await t.drain();
    expect(t.grid.isRowSelected("r5")).toBe(true);
    expect(await action(t)).toEqual(idsOf(eur(t)));
  });

  it("a server that answers with less than it was asked for is asked again", async () => {
    const pinnedTop = [1981, 1985, 1989].map((i) => makeRows(2000)[i]!); // EUR, not loaded
    const t = await filtered(
      { pinnedTop, maxRowsPerRequest: 10 },
      (a) => ({
        ...a,
        getRows: async (q, ctx) => {
          const answer = await a.getRows(q, ctx);
          if (ctx?.reason?.kind !== "aux" || !answer.ok || answer.value.kind !== "flat")
            return answer;
          return { ok: true, value: { ...answer.value, rows: answer.value.rows.slice(0, 1) } };
        },
      }),
      2000,
    );
    expect(t.log.filter((op) => op === "matches")).toHaveLength(3);
    expect(pinnedTop.map(({ id }) => t.grid.isRowSelected(id))).toEqual([true, true, true]);
  });

  it("a pinned row that is not loaded is asked about after a refresh", async () => {
    const pinnedTop = [makeRows(2000)[1981]!];
    const t = await filtered({ pinnedTop }, (a) => a, 2000);
    expect(t.grid.isRowSelected("r1981")).toBe(true);
    t.change("r1981", { ccy: "GBP" });
    void t.grid.refresh();
    await t.drain();
    expect(t.grid.isRowSelected("r1981")).toBe(false);
  });

  it("after a refresh, and after another filter, the server is asked anew", async () => {
    const rows = makeRows(40);
    const t = await filtered({
      pinnedTop: [rows[4]!],
      selection: scopedSelection({ onQueryChange: "follow" }),
    });
    moveOut(t, "r5");
    await t.drain();
    expect(["r4", "r5"].map(t.grid.isRowSelected)).toEqual([false, false]);
    // Both are EUR now, and nobody said so.
    t.change("r5", { ccy: "EUR" });
    t.change("r4", { ccy: "EUR" });
    void t.grid.refresh();
    await t.drain();
    expect(["r4", "r5"].map(t.grid.isRowSelected)).toEqual([true, true]);
    t.change("r4", { ccy: "GBP" });
    void t.grid.refresh();
    await t.drain();
    expect(t.grid.isRowSelected("r4")).toBe(false);
    t.grid.setFilter(eq("side", "bank")); // r4 is one
    await t.drain();
    expect(t.grid.isRowSelected("r4")).toBe(true);
  });
});
