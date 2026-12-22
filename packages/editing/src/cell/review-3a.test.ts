/** Third review of P12 cell mode: reproductions. A failing test is a finding. */
import { describe, expect, it } from "vitest";
import { gridError, type LivePatch } from "@bmesh/core";
import { mountCells, type CellHarness, type Item } from "./cell.harness";

type H = CellHarness;
const save = (h: H, rowId: string, columnId: string, value: unknown): void => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
};
const state = (h: H, rowId: string, columnId: keyof Item) => ({
  shown: h.shown(rowId, columnId),
  marked: h.session.getEditing().some((c) => c.rowId === rowId && c.columnId === columnId),
});
const cellPatch = (field: "name" | "amount" | "status", value: string): LivePatch<Item> => ({
  kind: "cell-update",
  rowId: "r1",
  field,
  value,
  previousValue: null,
});
const write = (h: H, change: Partial<Item>): void => {
  h.server.rows[1] = { ...h.server.rows[1]!, ...change };
};

describe("R3 a slow read of the row outlives the edits it was asked for", () => {
  it("R3-01 no live patches: the read of a doubt that a newer save ended writes the old value back", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.holdReads = true;
    h.session.discard("r1", "amount"); // Escape on the cell: in doubt, the row is read
    await h.settle();
    expect(h.reads).toHaveLength(1);
    h.reads[0]!.read(); // the server reads 50; the answer is slow
    save(h, "r1", "amount", "60");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "60", marked: false });
    h.reads[0]!.answer();
    await h.settle();
    expect(h.server.rows[1]!.amount).toBe("60");
    expect(state(h, "r1", "amount")).toEqual({ shown: "60", marked: false });
  });

  it("R3-02 no live patches: after a refresh ended the doubt, the slow read undoes the save of another cell", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.holdReads = true;
    h.session.discard("r1", "amount");
    await h.settle();
    const slow = h.reads[0]!;
    slow.read();
    h.holdReads = false;
    h.api.refresh();
    await h.settle();
    save(h, "r1", "name", "Renamed");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(state(h, "r1", "name")).toEqual({ shown: "Renamed", marked: false });
    slow.answer();
    await h.settle();
    expect(state(h, "r1", "name")).toEqual({ shown: "Renamed", marked: false });
  });
});

describe("R3 a patch that comes while another save of the cell is on its way", () => {
  it("R3-03 an older patch during a save that is refused shows as the server's value", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false;
    write(h, { amount: "7" }); // a colleague; their patch is late
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    save(h, "r1", "amount", "60");
    h.emit([cellPatch("amount", "7")]);
    await h.settle();
    h.saves[0]!.fail(gridError("validation", "Too much"));
    await h.settle();
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.server.rows[1]!.amount).toBe("50");
    const { shown, marked } = state(h, "r1", "amount");
    expect(marked || shown === "50", `shown ${shown}, marked ${marked}`).toBe(true);
  });
});

describe("R3 several cells of one row", () => {
  it("R3-04 answers in the other order: what the server changed itself is dropped without a mark", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "name", "First");
    save(h, "r1", "amount", "50");
    const [first, second] = [h.saves[0]!, h.saves[1]!];
    second.answer(second.handle());
    await h.settle();
    first.handle();
    write(h, { status: "matched" }); // a rule of the server, in the same write
    first.answer(h.server.rows[1]!);
    await h.settle();
    expect(h.requests).toHaveLength(0);
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
  });

  it("R3-05 the answer says another field than a patch from before it, and no echo comes", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false; // no echo to the writer
    save(h, "r1", "name", "First");
    write(h, { status: "matched" });
    h.emit([cellPatch("status", "matched")]); // a colleague
    await h.settle();
    h.saves[0]!.handle();
    write(h, { status: "open" }); // a rule of the server, in the same write as the save
    h.saves[0]!.answer(h.server.rows[1]!);
    await h.settle();
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
  });
});

describe("R3 the editor says when the server's value is another one", () => {
  it("R3-06 a foreign change during a save that is refused, with the editor open again", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    h.edit("r1", "amount", "55");
    write(h, { amount: "7" });
    h.emit([cellPatch("amount", "7")]);
    await h.settle();
    h.saves[0]!.fail(gridError("validation", "Too much"));
    await h.settle();
    expect(h.session.getView().editor?.hint).toMatch(/7/);
  });

  it("R3-07 a foreign change during a save that is confirmed, with the editor open again", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false;
    save(h, "r1", "amount", "50");
    h.edit("r1", "amount", "55");
    const row = h.saves[0]!.handle();
    write(h, { amount: "7" });
    h.emit([cellPatch("amount", "7")]);
    await h.settle();
    h.saves[0]!.answer(row);
    await h.settle();
    expect(h.session.getView().editor?.hint).toMatch(/7/);
  });

  it("R3-08 the late answer of the user's own save is not someone else's change", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 20 });
    save(h, "r1", "amount", "50");
    await new Promise((resolve) => setTimeout(resolve, 40));
    await h.settle();
    h.edit("r1", "amount", "55");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.session.getView().editor?.hint).toBeUndefined();
  });
});

describe("R3 saveTimeout", () => {
  it("R3-09 Infinity waits forever, and does not fail at once", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: Infinity });
    save(h, "r1", "amount", "50");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await h.settle();
    expect(h.session.getEditing()[0]?.phase).toBe("saving");
  });
});
