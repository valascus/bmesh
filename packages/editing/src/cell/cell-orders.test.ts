/**
 * What can come in which order around a save: its answer, reads of the row, refreshes and live patches
 * (the rules A to D of `row-ledger.ts`). `cell-session.fuzz.test.ts` looks for more of them.
 */
import { describe, expect, it } from "vitest";
import { gridError, type LivePatch } from "@bmesh/core";
import { mountCells, type CellHarness, type HarnessOptions, type Item } from "./cell.harness";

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

const honest = (h: H, rowId: string, columnId: keyof Item): void => {
  const isMarked = h.session.getEditing().some((c) => c.rowId === rowId && c.columnId === columnId);
  const server = h.server.rows.find(({ id }) => id === rowId)![columnId];
  const shown = h.shown(rowId, columnId).replace(/£|\.00$/g, "");
  if (!isMarked) expect(shown).toBe(String(server).replace(/\.00$/, ""));
};
describe("a slow read of the row outlives the edits it was asked for", () => {
  it("T-ED-13 no live patches: the read of a doubt that a newer save ended writes the old value back", async () => {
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

  it("T-ED-13 no live patches: after a refresh ended the doubt, the slow read undoes the save of another cell", async () => {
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

describe("a patch that comes while another save of the cell is on its way", () => {
  it("T-ED-13 an older patch during a save that is refused shows as the server's value", async () => {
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

describe("several cells of one row", () => {
  it("T-ED-13 answers in the other order: what the server changed itself is dropped without a mark", async () => {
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
    expect(h.requests).toHaveLength(1); // the two answers cannot be put in order: one read
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
  });

  it("T-ED-13 the answer says another field than a patch from before it, and no echo comes", async () => {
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

describe("the editor says when the server's value is another one", () => {
  it("T-ED-14 a foreign change during a save that is refused, with the editor open again", async () => {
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

  it("T-ED-14 a foreign change during a save that is confirmed, with the editor open again", async () => {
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

  it("T-ED-14 the late answer of the user's own save is not someone else's change", async () => {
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

describe("saveTimeout", () => {
  it("T-ED-12 Infinity waits forever, and does not fail at once", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: Infinity });
    save(h, "r1", "amount", "50");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await h.settle();
    expect(h.session.getEditing()[0]?.phase).toBe("saving");
  });
});

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("a save that was given up is still on its way", () => {
  it("T-ED-12 a read between the timeout and the write does not prove that it was refused", async () => {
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

  it("T-ED-12 the same with the answer after the user discarded it", async () => {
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

  it("T-ED-12 the late answer comes while the next value waits for its check", async () => {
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

describe.each([true, false])("matrix: a colleague on the same cell, echo %s", (echo) => {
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
    it.each(cases)(
      `T-ED-13 %s, the save is %s, saved before: ${before}`,
      async (order, outcome) => {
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
          if (step === "P") h.emit([cellPatch("amount", "7")]);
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
      },
    );
  }
});

describe("the moment between the answer and the frame", () => {
  it.each(["refresh", "sort", "patch", "delete and insert"])(
    "T-ED-11 %s between the confirmed save and the grid's next frame",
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
        h.emit([cellPatch("amount", "7")]);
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

describe("a confirmed save that the grid shows already", () => {
  it.each([false, true])(
    "T-ED-11 a refresh that was read before it brings the other value back (live %s)",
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

describe("what `getEditing()` tells an app before an export or an action", () => {
  it.each([false, true])(
    "T-ED-11 a saved value that the grid does not have yet (grouped %s, the read after it fails)",
    async (grouped) => {
      const h = await mountCells({ rows: 3 });
      if (grouped) {
        h.api.setGroupBy([{ field: "status" }] as never);
        h.api.expandAllGroups();
        await h.settle();
      }
      h.edit("r1", "amount", "50");
      void h.session.commit("enter");
      h.failReads = true;
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      const told = h.session.getEditing().length > 0;
      const row = h.api.getRow("r1")?.amount;
      const file = await h.api.exportData({ format: "csv", scope: "loaded" });
      expect(file.ok && String(file.value.content)).toContain("50");
      expect(told || row === "50").toBe(true);
    },
  );
});

describe("while it is not known what the server has", () => {
  /** r1 is saved as 50; a patch of a colleague's 7 from before that comes after it. */
  const inDoubt = async (): Promise<H> => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false;
    write(h, { amount: "7" });
    h.holdReads = true;
    h.api.refresh();
    await h.settle();
    h.reads[0]!.read(); // reads 7, and is slow
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.emit([cellPatch("amount", "7")]);
    await h.settle();
    return h;
  };

  it("T-ED-13 a late patch and a slow read that say the same are both from before the save", async () => {
    const h = await inDoubt();
    expect(state(h, "r1", "amount")).toEqual({ shown: "£50.00", marked: true });
    h.reads[0]!.answer();
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "£50.00", marked: true });
    h.reads[0]!.answer(); // the read of the row
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "50", marked: false });
    expect(h.api.getRow("r1")?.amount).toBe("50");
  });

  it("T-ED-06 an editor starts from what the user sees, not from the late value under it", async () => {
    const h = await inDoubt();
    expect(h.api.getRow("r1")?.amount).toBe("7");
    h.session.beginEdit("r1", { columnId: "amount" });
    expect(h.session.getView().editor).toMatchObject({ seed: "50", hint: undefined });
  });

  it("T-ED-11 the grid shows the saved value, and has an older patch in its queue", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.server.stream = false;
    write(h, { status: "matched" });
    h.emit([cellPatch("status", "matched")]); // a colleague; the grid shows it with the next frame
    save(h, "r1", "name", "x");
    h.edit("r1", "status", "open"); // what the screen still says
    void h.session.commit("enter");
    for (const each of h.saves.slice()) each.answer(each.handle());
    await h.settle();
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
  });

  it("T-ED-12 a save timed out, the next one was lost: the late answer of the first settles nothing", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 20 });
    save(h, "r1", "amount", "50");
    await wait(40);
    save(h, "r1", "amount", "60");
    const [first, second] = [...h.saves];
    const row = first!.handle();
    second!.handle();
    second!.fail(new Error("network"));
    await h.settle();
    first!.answer(row);
    await h.settle();
    h.session.discard("r1", "amount");
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "60", marked: false });
  });

  it("T-ED-12 the same when the user dropped the lost one before the first answers", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 20 });
    save(h, "r1", "amount", "50");
    await wait(40);
    save(h, "r1", "amount", "60");
    const [first, second] = [...h.saves];
    const row = first!.handle();
    second!.handle();
    second!.fail(new Error("network"));
    await h.settle();
    h.session.discard("r1", "amount");
    first!.answer(row);
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "60", marked: false });
  });

  it("T-ED-18 a save of the last adapter that the user dropped from the list is lost and stored", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 20 });
    save(h, "r1", "amount", "50");
    h.api.setAdapter(h.nextAdapter());
    await h.settle();
    await wait(40);
    const [entry] = h.session.getView().hidden;
    h.session.dismiss(entry!.id); // it timed out
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "2.00", marked: false });
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("network"));
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "50", marked: false });
  });

  it("T-ED-12 after a timeout Escape does not settle it, and a second Escape stops the waiting", async () => {
    const h = await mountCells({ rows: 3, saveTimeout: 20 });
    save(h, "r1", "amount", "50");
    await wait(40);
    expect(h.session.discard("r1", "amount")).toBe(true);
    h.api.refresh();
    await h.settle();
    expect(h.session.getEditing()).toMatchObject([{ rowId: "r1", phase: "unknown" }]);
    h.requests.length = 0;
    expect(h.session.discard("r1", "amount")).toBe(true);
    await h.settle();
    expect(h.requests).toHaveLength(1);
    expect(state(h, "r1", "amount")).toEqual({ shown: "2.00", marked: false });
    h.saves[0]!.answer(h.saves[0]!.handle()); // stored after all
    await h.settle();
    expect(state(h, "r1", "amount")).toEqual({ shown: "50", marked: false });
  });
});

describe("`hold` and the blocks of a long list", () => {
  it("T-ED-15 a saved row that the server moved far away: one row at a block's edge is left out until the next query", async () => {
    // Known, DV-12-23: the row keeps its place (OD-6), and so the blocks that load later are one off.
    const h = await mountCells({ rows: 1_200, live: true });
    save(h, "r0", "amount", "5");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    const [row] = h.server.rows.splice(0, 1);
    h.server.rows.splice(700, 0, row!);
    h.emit([{ kind: "row-move", rowId: "r0", fromIndex: 0, toIndex: 700 }]);
    const missing = async (): Promise<string[]> => {
      const seen = new Set<string | undefined>();
      for (let scrollTop = 0; scrollTop < 48_000; scrollTop += 400) {
        h.api.setViewport({ scrollTop });
        await h.settle();
        for (const id of h.api.getSnapshot().rowIdByIndex) seen.add(id);
      }
      return h.server.rows.flatMap(({ id }) => (seen.has(id) ? [] : [id]));
    };
    expect(await missing()).toEqual(["r500"]);
    h.api.refresh();
    await h.settle();
    expect(await missing()).toEqual([]);
  });
});
