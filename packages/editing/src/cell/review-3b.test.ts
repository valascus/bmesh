/** Third review of P12 cell mode: more reproductions. A failing test is a finding. */
import { describe, expect, it } from "vitest";
import { gridError, type LivePatch } from "@bmesh/core";
import { mountCells, type CellHarness, type HarnessOptions, type Item } from "./cell.harness";

type H = CellHarness;
const save = (h: H, rowId: string, columnId: string, value: unknown): void => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
};
const honest = (h: H, rowId: string, columnId: keyof Item): void => {
  const isMarked = h.session.getEditing().some((c) => c.rowId === rowId && c.columnId === columnId);
  const server = h.server.rows.find(({ id }) => id === rowId)![columnId];
  const shown = h.shown(rowId, columnId).replace(/£|\.00$/g, "");
  if (!isMarked) expect(shown).toBe(String(server).replace(/\.00$/, ""));
};
const patch = (field: "name" | "amount" | "status", value: string): LivePatch<Item> => ({
  kind: "cell-update",
  rowId: "r1",
  field,
  value,
  previousValue: null,
});
const write = (h: H, change: Partial<Item>): void => {
  h.server.rows[1] = { ...h.server.rows[1]!, ...change };
};
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("R3 a save that was given up is still on its way", () => {
  it("R3-10 a read between the timeout and the write does not prove that it was refused", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 20 });
    save(h, "r1", "amount", "50");
    await wait(40);
    h.api.refresh(); // reads 2.00: the save has not reached the server yet
    await h.settle();
    h.saves[0]!.handle(); // now it has
    h.saves[0]!.fail(new Error("Network error")); // and its answer is lost
    await h.settle();
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.server.rows[1]!.amount).toBe("50");
    honest(h, "r1", "amount");
  });

  it("R3-11 the same with the answer after the user discarded it", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 20 });
    save(h, "r1", "amount", "50");
    await wait(40);
    h.session.discard("r1", "amount");
    await h.settle();
    const late = h.saves[0]!;
    late.answer(late.handle());
    await h.settle();
    honest(h, "r1", "amount");
  });

  it("R3-12 the late answer comes while the next value waits for its check", async () => {
    let verdict: (message?: string) => void = () => {};
    let asks = false;
    const h = await mountCells({
      rows: 3,
      saveTimeout: 20,
      validateCell: () => (asks ? new Promise((resolve) => (verdict = resolve)) : undefined),
    });
    save(h, "r1", "amount", "50");
    await wait(40);
    asks = true;
    h.edit("r1", "amount", "60");
    void h.session.commit("blur");
    const late = h.saves[0]!;
    late.answer(late.handle());
    await h.settle();
    verdict();
    await h.settle();
    expect(h.saves.map(({ request }) => request.value)).toEqual(["60"]);
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    honest(h, "r1", "amount");
  });
});

describe.each([true, false])("R3 matrix: a colleague on the same cell, echo %s", (echo) => {
  // Every order of: the save is handled (H), a colleague writes (C), their patch comes (P), the answer (A).
  const orders = (left: string): string[] =>
    left === ""
      ? [""]
      : [...left].flatMap((c, i) => orders(left.slice(0, i) + left.slice(i + 1)).map((o) => c + o));
  const valid = orders("HCPA").filter(
    (o) => o.indexOf("C") < o.indexOf("P") && o.indexOf("H") < o.indexOf("A"),
  );
  const outcomes = ["ok", "refused", "lost"] as const;
  const cases = valid.flatMap((order) => outcomes.map((outcome) => [order, outcome] as const));
  for (const before of [false, true]) {
    it.each(cases)(`R3-13 %s, the save is %s, saved before: ${before}`, async (order, outcome) => {
      const h = await mountCells({ rows: 3, live: true } satisfies HarnessOptions);
      h.server.stream = echo;
      if (before) {
        save(h, "r1", "amount", "30");
        h.saves[0]!.answer(h.saves[0]!.handle());
        await h.settle();
      }
      save(h, "r1", "amount", "50");
      const own = h.saves[0]!;
      let row: Item | undefined;
      for (const step of order) {
        if (step === "H" && outcome !== "refused") row = own.handle();
        if (step === "C") write(h, { amount: "7" });
        if (step === "P") h.emit([patch("amount", "7")]);
        if (step === "A") {
          if (outcome === "ok") own.answer(row);
          else if (outcome === "lost") own.fail(new Error("Network error"));
          else own.fail(gridError("validation", "No"));
        }
        await h.settle();
      }
      h.session.discard("r1", "amount");
      await h.settle();
      honest(h, "r1", "amount");
      const written = h.server.rows[1]!.amount;
      h.api.refresh();
      await h.settle();
      expect(h.api.getRow("r1")!.amount).toBe(written);
      expect(h.session.getEditing()).toEqual([]);
    });
  }
});

describe("R3 the moment between the answer and the frame", () => {
  it.each(["refresh", "sort", "patch", "delete and insert"])(
    "R3-14 %s between the confirmed save and the grid's next frame",
    async (what) => {
      const h = await mountCells({ rows: 3, live: what === "patch" || what.startsWith("delete") });
      h.server.stream = false;
      save(h, "r1", "amount", "50");
      h.saves[0]!.answer(h.saves[0]!.handle());
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      if (what === "refresh") h.api.refresh();
      if (what === "sort") h.api.setSort([{ field: "name", direction: "desc" }]);
      if (what === "patch") {
        write(h, { amount: "7" });
        h.emit([patch("amount", "7")]);
      }
      if (what.startsWith("delete")) {
        const row = h.server.rows[1]!;
        h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
        h.emit([{ kind: "row-insert", rowId: "r1", row, index: 1 }]);
      }
      honest(h, "r1", "amount");
      await h.settle();
      honest(h, "r1", "amount");
      expect(h.session.getEditing()).toEqual([]);
      expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
    },
  );
});

describe("R3 a confirmed save that the grid shows already", () => {
  it.each([false, true])(
    "R3-15 a refresh that was read before it brings the other value back (live %s)",
    async (live) => {
      const h = await mountCells({ rows: 3, live });
      h.server.stream = false;
      save(h, "r1", "amount", "50");
      h.saves[0]!.handle();
      h.saves[0]!.fail(new Error("Network error")); // stored, the answer is lost
      await h.settle();
      h.holdReads = true;
      h.api.refresh();
      await h.settle();
      h.reads[0]!.read(); // reads 50, and is slow
      save(h, "r1", "amount", "2.00"); // the user puts the old value back
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      while (h.reads.length > 0) h.reads[0]!.answer();
      await h.settle();
      expect(h.server.rows[1]!.amount).toBe("2.00");
      honest(h, "r1", "amount");
    },
  );
});
