/** Fourth review: sequences against the rules A to D. A failing test is a finding. */
import { describe, expect, it } from "vitest";
import type { ColumnDef, LivePatch } from "@bmesh/core";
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
describe("R4: a value without a mark that the server does not have", () => {
  it("R4-01 the exception to A: a read hides the older patch that core still has in its queue", async () => {
    // Seed 611331 (live) in short. The patch is from before the save, and has the whole row.
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false; // no echo to the writer
    h.holdReads = true;
    h.api.refresh();
    await h.settle(); // a slow refresh is out
    save(h, "r1", "amount", "50");
    // From here on no frame runs: a busy page, or a tab in the background.
    const before = h.server.rows[1]!;
    const row = write(h, "r1", { due: "2027-01-01" }); // a colleague, before the save
    h.emit([{ kind: "row-update", rowId: "r1", row, previousRow: before }]);
    const stored = h.saves[0]!.handle();
    h.holdReads = false;
    h.api.refresh(); // waits for the first one, and goes as soon as that has answered
    h.reads[0]!.answer();
    await flush(); // promises, no frame
    expect(h.requests).toHaveLength(2);
    expect(h.api.getRow("r1")!.amount).toBe("50"); // read after the save
    h.saves[0]!.answer(stored);
    await flush();
    await h.settle(); // the frame: core applies the patch that waited
    expect(h.server.rows[1]!.amount).toBe("50");
    expect(phaseOf(h, "r1", "amount") ?? h.api.getRow("r1")!.amount).toBe("50");
  });

  it("R4-02 a field that goes there and back: a refresh in between makes the late patch news", async () => {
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

  const money: ColumnDef<Item> = {
    id: "money",
    type: "custom",
    header: "Money",
    editable: true,
    valueGetter: (row: Item) => row.amount,
  } as ColumnDef<Item>;

  it("R4-03 a column without a field: a late patch after the answer shows unmarked, also when the read fails", async () => {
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

  it("R4-04 two columns of one field: the doubt marks the first one, not the one that was edited", async () => {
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

  it("R4-05 back to a view that core kept, after the exception to A", async () => {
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

describe("R4: a mark or a read that does not end", () => {
  it("R4-10 a row that was edited once: two fields that change in turn cost one read per change, for ever", async () => {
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
    expect({ reads: h.requests.length, marks }).toEqual({ reads: 2, marks: 2 });
  });

  it("R4-11 a field that changes faster than a read answers keeps a cell of that row in doubt, and reads without a pause", async () => {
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

  it("R4-12 a doubt about a row that the server has not any more stays in the list, and nothing is read", async () => {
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

  it("R4-13 a read that never answers: Escape does nothing, and no later doubt of the row is read", async () => {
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

  it("R4-14 two cells of one row in doubt after one answer: one read", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.requests.length = 0;
    const row = { ...h.server.rows[1]!, name: "Z", due: "2027-03-03" };
    h.server.rows[1] = row;
    h.emit([{ kind: "row-update", rowId: "r1", row, previousRow: row }]);
    await h.settle();
    expect(h.requests).toHaveLength(1);
    expect(h.session.getEditing()).toEqual([]);
  });

  it("R4-15 detached, stopped, answered, started and attached again: the doubt ends", async () => {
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
