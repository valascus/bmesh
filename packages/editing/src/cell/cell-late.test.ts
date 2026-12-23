/**
 * Late patches, and marks and reads that have to end (the rules A to D of `row-ledger.ts`), one order
 * at a time. `cell-session.fuzz.test.ts` looks for more of them.
 */
import { types } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gridError, type ColumnDef, type LivePatch } from "@bmesh/core";
import { flush, itemColumns, mountCells, type CellHarness, type Item } from "./cell.harness";

type H = CellHarness;
const save = (h: H, rowId: string, columnId: string, value: unknown): void => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
};
const phaseOf = (h: H, rowId: string, columnId: string): string | undefined =>
  h.session.getEditing().find((c) => c.rowId === rowId && c.columnId === columnId)?.phase;
const at = (h: H, id: string): number => h.server.rows.findIndex((row) => row.id === id);
const write = (h: H, id: string, change: Partial<Item>): Item =>
  (h.server.rows[at(h, id)] = { ...h.server.rows[at(h, id)]!, ...change });
const patch = (rowId: string, field: keyof Item, value: string): LivePatch<Item> => ({
  kind: "cell-update",
  rowId,
  field: field as "name",
  value,
  previousValue: null,
});
const money: ColumnDef<Item> = {
  id: "money",
  type: "custom",
  header: "Money",
  editable: true,
  valueGetter: (row: Item) => row.amount,
} as ColumnDef<Item>;

describe("a value without a mark that the server does not have", () => {
  it("T-ED-13 a row from before the save arrives late: what else it changes is in doubt too", async () => {
    const h = await mountCells({ live: true });
    const previousRow = h.server.rows[1]!;
    const row = write(h, "r1", { status: "matched" });
    save(h, "r1", "amount", "50");
    write(h, "r1", { status: "open" }); // back, before the save is stored
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.failReads = true;
    h.emit([{ kind: "row-update", rowId: "r1", row, previousRow }]);
    await h.settle();
    const marked = h.session.getView().marks.map(({ columnId, phase }) => `${columnId} ${phase}`);
    expect(marked.sort()).toEqual(["amount unknown", "status unknown"]);
    h.failReads = false;
    h.api.refresh();
    await h.settle();
    expect(h.api.getRow("r1")).toMatchObject({ amount: "50", status: "open" });
    expect(h.session.getView().marks).toEqual([]);
  });

  it("T-ED-11 the answer goes over a patch that core still has in its queue", async () => {
    // Seed 611331 (live) in short. No frame runs from the patch to the answer.
    const h = await mountCells({ rows: 3, live: true });
    h.holdReads = true;
    h.api.refresh();
    await h.settle(); // a slow refresh is out
    h.edit("r1", "amount", "50");
    const before = h.server.rows[1]!;
    const row = write(h, "r1", { due: "2027-01-01" }); // a colleague; the patch has the whole row
    h.emit([{ kind: "row-update", rowId: "r1", row, previousRow: before }]);
    void h.session.commit("enter");
    h.saves[0]!.handle(); // with its echo
    const stored = write(h, "r1", { name: "Set by the server" }); // a rule, in the same write
    h.reads[0]!.answer(); // reads all of it
    await flush();
    h.saves[0]!.answer(stored);
    await flush();
    await h.settle(); // the frame
    expect(h.server.rows[1]!.name).toBe("Set by the server");
    expect(phaseOf(h, "r1", "name") ?? h.shown("r1", "name")).toBe("Set by the server");
  });

  it("T-ED-13 a field that goes there and back: a refresh in between does not make the late patch news", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false;
    h.delayed = [];
    // A colleague sets it to matched and back to open; both patches are late.
    write(h, "r1", { status: "matched" });
    h.emit([patch("r1", "status", "matched")]);
    write(h, "r1", { status: "open" });
    h.emit([patch("r1", "status", "open")]);
    save(h, "r1", "status", "matched");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.deliver();
    await h.settle();
    h.api.refresh();
    await h.settle();
    h.deliver();
    await h.settle();
    expect(h.server.rows[1]!.status).toBe("matched");
    expect(phaseOf(h, "r1", "status") ?? h.shown("r1", "status")).toBe("matched");
  });

  it("T-ED-13 a column without a field: a late patch after the answer is marked, also when the read fails", async () => {
    const h = await mountCells({
      rows: 3,
      live: true,
      columns: [itemColumns[0]!, itemColumns[1]!, money],
      editors: { money: { kind: "money" } },
    });
    h.server.stream = false;
    save(h, "r1", "money", "50");
    h.saves[0]!.answer(write(h, "r1", { amount: "50" }));
    await h.settle();
    expect(h.shown("r1", "money")).toBe("50");
    h.failReads = true;
    h.emit([patch("r1", "amount", "7")]); // from before the save
    await h.settle();
    const phase = phaseOf(h, "r1", "money");
    expect(phase ?? h.shown("r1", "money")).not.toBe("7");
  });

  it("T-ED-13 two columns of one field: the doubt marks both", async () => {
    const extra: ColumnDef<Item> = {
      id: "amount2",
      field: "amount",
      type: "currency",
      currency: "GBP",
      header: "Payable",
      editable: true,
    };
    const h = await mountCells({ rows: 3, live: true, columns: [...itemColumns, extra] });
    h.server.stream = false;
    save(h, "r1", "amount2", "50");
    h.saves[0]!.answer(write(h, "r1", { amount: "50" }));
    await h.settle();
    h.holdReads = true;
    h.emit([patch("r1", "amount", "7")]);
    await h.settle();
    expect(phaseOf(h, "r1", "amount")).toBe("unknown");
    expect(phaseOf(h, "r1", "amount2")).toBe("unknown");
  });

  it("T-ED-11 back to a view that core kept", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "name", "New");
    await h.settle();
    const row = h.saves[0]!.handle();
    h.api.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    h.saves[0]!.answer(row);
    await h.settle();
    h.holdReads = true;
    h.api.setSort([]);
    await h.settle();
    expect(phaseOf(h, "r1", "name") ?? h.shown("r1", "name")).toBe("New");
  });
});

describe("a mark or a read that does not end", () => {
  it("T-ED-13 a row that was edited once: changes of fields that were not saved cost nothing", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.requests.length = 0;
    let marks = 0;
    for (let i = 0; i < 20; i += 1) {
      const field = i % 2 === 0 ? "name" : "due";
      const value = field === "name" ? `N${i}` : `2027-01-${10 + i}`;
      write(h, "r1", { [field]: value });
      h.emit([patch("r1", field, value)]);
      if (phaseOf(h, "r1", field) === "unknown") marks += 1;
      await h.settle();
    }
    expect({ reads: h.requests.length, marks }).toEqual({ reads: 0, marks: 0 });
  });

  it("T-ED-13 a field that changes faster than a read answers does not keep another cell of that row in doubt", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.requests.length = 0;
    h.holdReads = true;
    h.session.discard("r1", "amount");
    await h.settle();
    for (let i = 0; i < 30; i += 1) {
      write(h, "r1", { name: `Tick ${i}` }); // not the field in doubt
      h.reads[0]?.read();
      write(h, "r1", { name: `Tock ${i}` });
      h.emit([patch("r1", "name", `Tock ${i}`)]);
      h.reads[0]?.answer(); // says 50 each time
      await h.settle();
    }
    expect({ phase: phaseOf(h, "r1", "amount"), many: h.requests.length > 3 }).toEqual({
      phase: undefined,
      many: false,
    });
  });

  it("T-ED-12 a doubt about a row that the server has not any more ends", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.server.rows.splice(1, 1); // a colleague; there are no live patches
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.api.getRow("r1")).toBeUndefined();
    const reads = h.requests.length;
    h.api.refresh();
    await h.settle();
    expect(h.requests.length).toBe(reads + 1);
    expect(h.session.getView().hidden).toEqual([]);
  });

  it("T-ED-12 a read that never answers: Escape reads again, and later doubts are read", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.holdReads = true;
    h.session.discard("r1", "amount");
    await h.settle();
    h.holdReads = false; // that one hangs; the server is fine again
    const isOut = h.session.discard("r1", "amount");
    await h.settle();
    const first = phaseOf(h, "r1", "amount");
    h.api.refresh(); // the only way out
    await h.settle();
    expect(phaseOf(h, "r1", "amount")).toBeUndefined();
    save(h, "r1", "name", "X");
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.session.discard("r1", "name");
    await h.settle();
    expect({ isOut, first, later: phaseOf(h, "r1", "name") }).toEqual({
      isOut: true,
      first: undefined,
      later: undefined,
    });
  });

  it("T-ED-13 a patch of fields that were not saved is news", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.requests.length = 0;
    const row = { ...h.server.rows[1]!, name: "Z", due: "2027-03-03" };
    h.server.rows[1] = row;
    h.emit([{ kind: "row-update", rowId: "r1", row, previousRow: row }]);
    await h.settle();
    expect(h.requests).toHaveLength(0);
    expect(h.session.getEditing()).toEqual([]);
  });

  it("T-ED-12 detached, stopped, answered, started and attached again: the doubt ends", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    await h.settle();
    h.session.attach()();
    h.api.stop();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.api.start();
    h.session.attach();
    await h.settle();
    expect(phaseOf(h, "r1", "amount") ?? h.shown("r1", "amount")).toBe("50");
  });
});

describe("what a doubt and a save cost", () => {
  const patch = (field: keyof Item, value: string): LivePatch<Item> => ({
    kind: "cell-update",
    rowId: "r1",
    field: field as "name",
    value,
    previousValue: null,
  });

  it("T-ED-11 grouped: a change of a row that was edited costs no more than one of a row that never was", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    const change = async (field: "name" | "due", value: string, at = 1): Promise<number> => {
      h.grouped.length = 0;
      h.requests.length = 0;
      h.server.rows[at] = { ...h.server.rows[at]!, [field]: value };
      h.emit([{ ...patch(field, value), rowId: `r${at}` } as LivePatch<Item>]);
      await h.settle();
      return h.grouped.length + h.requests.length;
    };
    const costs = [
      await change("name", "A"),
      await change("due", "2027-01-01"),
      await change("name", "B"),
      await change("due", "2027-01-02"),
    ];
    await change("name", "C", 2);
    const plain = await change("due", "2027-01-03", 2);
    expect(costs).toEqual([plain, plain, plain, plain]);
  });

  it("T-ED-12 a request that never answers after its timeout: the next confirmed save is in doubt until Escape", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 5 });
    save(h, "r1", "amount", "50");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(phaseOf(h, "r1", "amount")).toBe("error");
    save(h, "r1", "amount", "60");
    const second = h.saves[1]!;
    second.answer(second.handle());
    await h.settle();
    h.api.refresh();
    await h.settle();
    expect(phaseOf(h, "r1", "amount")).toBe("unknown"); // rule C, as documented
    expect(h.session.discard("r1", "amount")).toBe(true); // and Escape is the way out
    await h.settle();
    expect(phaseOf(h, "r1", "amount") ?? h.shown("r1", "amount")).toBe("60");
  });

  it("T-ED-12 a doubt under a refused save, dropped with Escape, ends", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    save(h, "r1", "amount", "60");
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.session.getEditing()).toEqual([]);
    expect(h.shown("r1", "amount")).toBe("2.00");
  });

  it("T-ED-12 the server is down for a while: the doubt ends by itself with the next answer", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("Network error"));
    h.failReads = true;
    await h.settle();
    h.session.discard("r1", "amount");
    await h.settle();
    expect(phaseOf(h, "r1", "amount")).toBe("unknown");
    expect(h.requests.length).toBeLessThan(4);
    h.failReads = false;
    h.api.refresh();
    await h.settle();
    expect(phaseOf(h, "r1", "amount") ?? h.shown("r1", "amount")).toBe("50");
  });

  it("T-ED-13 four cells of one row saved at once, answered in every order: the server's values, and few reads", async () => {
    const orders = [
      [0, 1, 2, 3],
      [3, 2, 1, 0],
      [1, 3, 0, 2],
      [2, 0, 3, 1],
    ];
    for (const live of [false, true]) {
      for (const order of orders) {
        const h = await mountCells({ rows: 3, live });
        save(h, "r1", "name", "A");
        save(h, "r1", "amount", "50");
        save(h, "r1", "due", "2027-05-05");
        save(h, "r1", "status", "matched");
        const saves = [...h.saves];
        const rows = saves.map((each) => each.handle());
        h.requests.length = 0;
        for (const i of order) {
          saves[i]!.answer(rows[i]!);
          await h.settle();
        }
        expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
        expect(h.session.getEditing()).toEqual([]);
        expect(h.requests.length, `${live} ${order.join()}`).toBeLessThanOrEqual(3);
      }
    }
  });

  it("T-ED-11 detached with a save on its way, and never attached again: the grid still gets the value", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.session.attach()();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.api.getRow("r1")!.amount).toBe("50");
    expect(h.session.getEditing()).toEqual([]);
  });

  it("T-ED-13 a status that the server never tells back in the same spelling does not read for ever", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer({ ...h.saves[0]!.handle(), amount: "50.00" });
    await h.settle();
    h.requests.length = 0;
    for (let i = 0; i < 6; i += 1) {
      h.emit([patch("amount", i % 2 ? "50" : "50.0000")]);
      await h.settle();
    }
    expect(h.requests).toHaveLength(0);
  });
});

describe("a row that goes and comes back in one frame", () => {
  const save = (h: H, columnId: string, value: unknown): void => {
    h.edit("r1", columnId, value);
    void h.session.commit("enter");
  };
  const goAndCome = (h: H, change: Partial<Item>): void => {
    const [row] = h.server.rows.splice(1, 1);
    h.emit([{ kind: "row-delete", rowId: "r1", row: row!, index: 1 }]);
    const next = { ...row!, ...change };
    h.server.rows.splice(1, 0, next);
    h.emit([{ kind: "row-insert", rowId: "r1", row: next, index: 1 }]);
  };
  const cellPatch = (field: keyof Item, value: string): LivePatch<Item> => ({
    kind: "cell-update",
    rowId: "r1",
    field: field as "name",
    value,
    previousValue: null,
  });
  const shows = (h: H, field: keyof Item): string =>
    phaseOf(h, "r1", field) ?? h.shown("r1", field);

  it("T-ED-13 with a new value and a patch behind it", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    goAndCome(h, { name: "Back" });
    h.server.rows[1] = { ...h.server.rows[1]!, name: "Later" };
    h.emit([cellPatch("name", "Later")]);
    await h.settle();
    expect(shows(h, "name")).toBe("Later");
    expect(h.session.getEditing()).toEqual([]);
  });

  it("T-ED-13 while a query loads: what came back with it is marked, and then the server's", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.holdReads = true;
    h.api.setSort([{ field: "name", direction: "asc" }]);
    await h.settle();
    goAndCome(h, { name: "Back", amount: "51" });
    await flush();
    h.scheduler.tick();
    await flush();
    const during = { name: shows(h, "name"), amount: shows(h, "amount") };
    h.holdReads = false;
    while (h.reads.length > 0) h.reads[0]!.answer();
    await h.settle();
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
    expect(h.session.getEditing()).toEqual([]);
    expect(during, "during the load").toEqual({ name: "unknown", amount: "unknown" }); // marked
  });

  it("T-ED-13 a save sent before the row went, answered after it is back with another value", async () => {
    for (const echo of [true, false]) {
      const h = await mountCells({ rows: 3, live: true });
      h.server.stream = echo;
      save(h, "amount", "50");
      const row = h.saves[0]!.handle();
      goAndCome(h, { amount: "70" });
      h.saves[0]!.answer(row);
      await h.settle();
      await h.settle();
      expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
      expect(h.session.getEditing()).toEqual([]);
    }
  });

  it("T-ED-11 a status that the grouping uses, saved: the row goes to its group with the value", async () => {
    for (const afterEdit of ["hold", "move"] as const) {
      const h = await mountCells({ rows: 4, live: true, afterEdit });
      h.api.setGroupBy([{ field: "status" }] as never);
      h.api.expandAllGroups();
      await h.settle();
      save(h, "status", "matched");
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      await h.settle();
      expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
      expect(h.session.getEditing()).toEqual([]);
    }
  });
});

describe("what the grid still has to do", () => {
  it("T-ED-11 the grid shows the saved value already, and an older answer lands before its next frame", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false;
    write(h, "r1", { status: "matched" });
    h.emit([patch("r1", "status", "matched")]);
    await h.settle(); // shown
    write(h, "r1", { status: "open" }); // a colleague; the patch is late
    h.holdReads = true;
    h.api.refresh();
    await h.settle();
    h.reads[0]!.read(); // reads open
    save(h, "r1", "status", "matched");
    h.edit("r1", "status", "open");
    h.session.cancel();
    // Not a change for the grid, but the server has to be told: the cell is not sure of it.
    h.edit("r1", "status", "open");
    void h.session.commit("enter");
    h.edit("r1", "status", "matched");
    void h.session.commit("enter");
    while (h.saves.length > 0) {
      const [each] = h.saves;
      each!.answer(each!.handle());
      await flush();
    }
    h.reads[0]!.answer(); // no frame has run
    await flush();
    expect(phaseOf(h, "r1", "status") ?? h.shown("r1", "status")).toBe("matched");
    await h.settle();
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
  });

  it("T-ED-13 a row that went and is back before the answer is not gone", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false;
    save(h, "r1", "due", "2027-05-28");
    const [row] = h.server.rows.splice(1, 1);
    h.emit([{ kind: "row-delete", rowId: "r1", row: row!, index: 1 }]);
    await h.settle();
    h.holdReads = true; // what the session does, not a request that core makes
    h.server.rows.splice(1, 0, row!);
    h.emit([{ kind: "row-insert", rowId: "r1", row: row!, index: 1 }]);
    h.saves[0]!.handle();
    h.saves[0]!.answer(); // stored as sent; the grid has not drawn the row yet
    await flush();
    await h.settle();
    const during = phaseOf(h, "r1", "due") ?? h.shown("r1", "due");
    expect(["unknown", "2027-05-28"]).toContain(during);
    for (const read of h.reads.slice()) read.answer();
    await h.settle();
    expect(phaseOf(h, "r1", "due") ?? h.shown("r1", "due")).toBe("2027-05-28");
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
  });

  it("T-ED-13 a `valueGetter` that cannot be watched counts as one that shows every field", async () => {
    const secret: ColumnDef<Item> = {
      ...money,
      valueGetter: (row: Item) => {
        if (types.isProxy(row)) throw new Error("not a row of mine");
        return row.amount;
      },
    } as ColumnDef<Item>;
    const h = await mountCells({
      rows: 3,
      live: true,
      columns: [itemColumns[0]!, itemColumns[1]!, secret],
      editors: { money: { kind: "money" } },
    });
    h.server.stream = false;
    save(h, "r1", "money", "50");
    h.saves[0]!.answer(write(h, "r1", { amount: "50" }));
    await h.settle();
    h.failReads = true;
    h.emit([patch("r1", "amount", "7")]);
    await h.settle();
    expect(phaseOf(h, "r1", "money")).toBe("unknown");
  });

  it("T-ED-06 a custom column without `formatValue`: the mark shows what was entered", async () => {
    const h = await mountCells({
      columns: [itemColumns[0]!, itemColumns[1]!, money],
      editors: { money: { kind: "money" } },
    });
    save(h, "r1", "money", "50");
    expect(h.session.getView().marks).toMatchObject([{ phase: "saving", text: "50" }]);
  });
});

describe("one read at a time for a row, and pauses between them", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  it("T-ED-13 the saved field changes faster than it can be read: the mark stays, the reads get fewer", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.requests.length = 0;
    h.holdReads = true;
    const count: number[] = [];
    for (let i = 0; i < 600; i += 1) {
      h.reads[0]?.read();
      h.emit([patch("r1", "amount", String(1_000 + i))]);
      write(h, "r1", { amount: String(1_000 + i) });
      h.reads[0]?.answer();
      await flush();
      vi.advanceTimersByTime(100); // ten changes a second, for a minute
      await flush();
      expect(h.reads.length).toBeLessThanOrEqual(1);
      if (i % 200 === 199) count.push(h.requests.length);
    }
    expect(phaseOf(h, "r1", "amount")).toBe("unknown");
    expect(count[0]!).toBeLessThanOrEqual(8);
    expect(count[2]! - count[1]!).toBeLessThanOrEqual(2);
    // It comes to rest: the next read ends it.
    h.holdReads = false;
    vi.advanceTimersByTime(30_000);
    for (const read of h.reads.slice()) read.answer();
    await h.settle();
    vi.advanceTimersByTime(30_000);
    await h.settle();
    expect(phaseOf(h, "r1", "amount") ?? h.shown("r1", "amount")).toBe("1599");
  });

  it("T-ED-12 a read that hangs is given up after `saveTimeout`, like a save", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.holdReads = true;
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.reads).toHaveLength(1);
    h.holdReads = false;
    vi.advanceTimersByTime(29_999);
    await h.settle();
    expect(phaseOf(h, "r1", "amount")).toBe("unknown");
    vi.advanceTimersByTime(1);
    await h.settle();
    expect(phaseOf(h, "r1", "amount") ?? h.shown("r1", "amount")).toBe("50");
  });
});
