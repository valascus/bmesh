/** Fourth review, part 2: what the random test does not see. A failing test is a finding. */
import { describe, expect, it } from "vitest";
import { gridError, type LivePatch } from "@bmesh/core";
import { mountCells, type CellHarness, type Item } from "./cell.harness";

type H = CellHarness;
const save = (h: H, rowId: string, columnId: string, value: unknown): void => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
};
const phaseOf = (h: H, rowId: string, columnId: string): string | undefined =>
  h.session.getEditing().find((c) => c.rowId === rowId && c.columnId === columnId)?.phase;
const write = (h: H, change: Partial<Item>): Item =>
  (h.server.rows[1] = { ...h.server.rows[1]!, ...change });
const patch = (field: keyof Item, value: string): LivePatch<Item> => ({
  kind: "cell-update",
  rowId: "r1",
  field: field as "name",
  value,
  previousValue: null,
});

describe("R4 more", () => {
  it("R4-20 grouped: every change of a row that was edited once costs more requests than one of a row that never was", async () => {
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

  it("R4-21 a request that never answers after its timeout: the next confirmed save stays in doubt for ever", async () => {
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

  it("R4-22 a doubt under a refused save, dropped with Escape, ends", async () => {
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

  it("R4-23 the server is down for a while: the doubt ends by itself with the next answer", async () => {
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

  it("R4-24 four cells of one row saved at once, answered in every order: at most one read, and the server's values", async () => {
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

  it("R4-25 detached with a save on its way, and never attached again: the grid still gets the value", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r1", "amount", "50");
    h.session.attach()();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.api.getRow("r1")!.amount).toBe("50");
    expect(h.session.getEditing()).toEqual([]);
  });

  it("R4-26 a status that the server never tells back in the same spelling does not read for ever", async () => {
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
