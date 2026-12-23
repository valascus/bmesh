/** Cell mode in a grid whose live changes wait until the user applies them (`deferredLive()`). */
import { describe, expect, it, vi } from "vitest";
import { gridError, Operator, type LivePatch } from "@bmesh/core";
import {
  flush,
  itemColumns,
  mountCells,
  type CellHarness,
  type HarnessOptions,
  type Item,
} from "./cell.harness";

type H = CellHarness;
const mount = (options: HarnessOptions = {}): Promise<H> =>
  mountCells({ rows: 5, live: true, deferred: true, ...options });
const save = (h: H, rowId: string, columnId: string, value: unknown): void => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
};
const live = (h: H) => {
  const { stale, pendingCount } = h.api.getSnapshot().live!;
  return { stale, pendingCount };
};
const phaseOf = (h: H, rowId: string, columnId: string): string | undefined =>
  h.session.getEditing().find((c) => c.rowId === rowId && c.columnId === columnId)?.phase;
const ids = (h: H): string => h.api.getSnapshot().rowIdByIndex.join();
/** A colleague writes; the patch comes at once, or later with `h.emit`. */
const write = (h: H, rowId: string, change: Partial<Item>): LivePatch<Item> => {
  const at = h.server.rows.findIndex(({ id }) => id === rowId);
  const previousRow = h.server.rows[at]!;
  const row = { ...previousRow, ...change };
  h.server.rows[at] = row;
  return { kind: "row-update", rowId, row, previousRow };
};
const move = (h: H, from: number, to: number): LivePatch<Item> => {
  const [row] = h.server.rows.splice(from, 1);
  h.server.rows.splice(to, 0, row!);
  return { kind: "row-move", rowId: row!.id, fromIndex: from, toIndex: to };
};
const apply = async (h: H): Promise<void> => {
  const result = h.api.applyPending();
  await h.settle();
  expect((await result).ok).toBe(true);
};

describe("a save while live changes wait", () => {
  it("T-ED-11 a confirmed save shows at once, the changes of others go on waiting", async () => {
    for (const isBare of [false, true]) {
      const h = await mount();
      h.emit([write(h, "r2", { amount: "70" }), write(h, "r1", { due: "2027-01-01" })]);
      await h.settle();
      expect(live(h)).toEqual({ stale: true, pendingCount: 2 });
      save(h, "r1", "amount", "50");
      const row = h.saves[0]!.handle();
      h.saves[0]!.answer(isBare ? undefined : row);
      await flush(); // no frame
      expect(h.api.getRow("r1")).toMatchObject({ amount: "50", due: "2026-12-01" });
      expect(h.api.getRow("r2")).toMatchObject({ amount: "3.00" });
      await h.settle();
      expect(live(h)).toEqual({ stale: true, pendingCount: 2 });
      expect(h.said.at(-1)).toBe("Saved");
      await apply(h);
      expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
      expect(h.api.getRow("r2")).toEqual(h.server.rows[2]);
      expect(h.requests.length).toBeLessThanOrEqual(1); // in place; core confirms the page
    }
  });

  it("T-ED-11 the echo of the user's own save is not a change that waits", async () => {
    for (const isWhole of [false, true]) {
      for (const order of ["before", "after", "refused"] as const) {
        const h = await mount();
        h.server.stream = false;
        save(h, "r1", "amount", "50");
        const before = h.server.rows[1]!;
        const row = h.saves[0]!.handle();
        const echo: LivePatch<Item> = isWhole
          ? { kind: "row-update", rowId: "r1", row, previousRow: before }
          : {
              kind: "cell-update",
              rowId: "r1",
              field: "amount",
              value: "50",
              previousValue: "2.00",
            };
        if (order !== "after") h.emit([echo]);
        await h.settle();
        expect(live(h)).toEqual({ stale: false, pendingCount: 0 });
        if (order === "refused") {
          // Then it was not the echo, or the refusal is wrong: a change like any other.
          h.saves[0]!.fail(gridError("validation", "no"));
          await h.settle();
          expect(live(h).pendingCount).toBe(1);
          h.session.discard("r1", "amount");
          await h.settle();
          expect(phaseOf(h, "r1", "amount")).toBeUndefined();
          expect(h.api.getRow("r1")?.amount).toBe("50");
          continue;
        }
        h.saves[0]!.answer(row);
        await h.settle();
        if (order === "after") h.emit([echo]);
        await h.settle();
        expect({ isWhole, order, ...live(h) }).toEqual({
          isWhole,
          order,
          stale: false,
          pendingCount: 0,
        });
        expect(h.api.getRow("r1")?.amount).toBe("50");
      }
    }
  });

  it("T-ED-11 an echo that comes while another query loads does not bring the old value back", async () => {
    for (const isWhole of [false, true]) {
      const h = await mount();
      h.server.stream = false;
      save(h, "r1", "amount", "50");
      const previousRow = h.server.rows[1]!;
      const row = h.saves[0]!.handle();
      h.saves[0]!.answer(row);
      await h.settle();
      const show = (value: string): void =>
        void h.api.setFilter({
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value },
        } as never);
      show("matched");
      await h.settle();
      h.holdReads = true;
      show("open");
      await h.settle();
      expect(h.api.getRow("r1")).toBeUndefined();
      h.emit([
        isWhole
          ? { kind: "row-update", rowId: "r1", row, previousRow }
          : {
              kind: "cell-update",
              rowId: "r1",
              field: "amount",
              value: "50",
              previousValue: "2.00",
            },
      ]);
      h.holdReads = false;
      while (h.reads.length > 0) h.reads[0]!.answer();
      await h.settle();
      expect({ isWhole, amount: h.api.getRow("r1")?.amount, ...live(h) }).toEqual({
        isWhole,
        amount: "50",
        stale: false,
        pendingCount: 0,
      });
    }
  });

  it("T-ED-16 a row that was deleted, and came back while the grid was stopped, is not removed", async () => {
    const h = await mount();
    const row = h.server.rows[1]!;
    h.server.rows.splice(1, 1);
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.api.stop();
    h.server.rows.splice(1, 0, row);
    h.api.start();
    await h.settle();
    h.edit("r1", "amount", "9");
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "matched" },
    } as never);
    await h.settle();
    expect(h.session.getEditing().map(({ error }) => error)).toEqual([undefined]);
  });

  it("T-ED-16 a delete that waits is still known after a remount: a value that is being checked is not sent", async () => {
    let settle: (message?: string) => void = () => {};
    const h = await mount({
      validateCell: () => new Promise<string | undefined>((resolve) => void (settle = resolve)),
    });
    const row = h.server.rows[1]!;
    h.server.rows.splice(1, 1);
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.edit("r1", "amount", "9");
    void h.session.commit("blur");
    expect(phaseOf(h, "r1", "amount")).toBe("saving");
    h.session.attach()();
    h.session.attach();
    await apply(h);
    settle();
    await h.settle();
    expect(h.saves).toHaveLength(0);
    expect(h.session.getEditing()).toMatchObject([
      { rowId: "r1", columnId: "amount", phase: "error", error: "This item was removed" },
    ]);
  });

  it("T-ED-13 a row that is not loaded is not read again for every change of it", async () => {
    const h = await mount({ deferred: false });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "matched" },
    } as never);
    await h.settle();
    expect(h.api.getRow("r1")).toBeUndefined();
    const reads = (): number => h.requests.filter(({ filter }) => filter?.kind === "id-in").length;
    h.emit([write(h, "r1", { amount: "60" })]); // from before the save, for all the grid knows
    await h.settle();
    expect(reads()).toBe(1);
    for (let i = 0; i < 6; i += 1) {
      h.emit([write(h, "r1", i % 2 ? { name: `N${i}` } : { due: `2028-01-1${i}` })]);
      await h.settle();
    }
    expect(reads()).toBe(1);
  });

  it("T-ED-13 a change of the cell from before the save is over; one from after it goes over it with the apply", async () => {
    // Known order: it waits already when the user saves, and the answer has the user's value.
    const h = await mount();
    h.emit([write(h, "r1", { amount: "7" })]);
    await h.settle();
    expect(h.api.getRow("r1")?.amount).toBe("2.00");
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(live(h)).toEqual({ stale: false, pendingCount: 0 });
    // After the save: the first one is checked, since it could be older. Then it waits.
    h.requests.length = 0;
    h.emit([write(h, "r1", { amount: "8" })]);
    expect(phaseOf(h, "r1", "amount")).toBe("unknown");
    await h.settle();
    expect(h.requests).toHaveLength(1);
    expect(h.session.getEditing()).toEqual([]);
    expect(h.shown("r1", "amount")).toBe("50");
    expect(live(h)).toEqual({ stale: true, pendingCount: 1 });
    await apply(h);
    expect(h.shown("r1", "amount")).toBe("8");
  });

  it("T-ED-13 order not known: a doubt, and then the server's value", async () => {
    const h = await mount();
    h.server.stream = false;
    const late = write(h, "r1", { amount: "7" }); // before the save, and heard after it
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.holdReads = true;
    h.emit([late]);
    await h.settle();
    expect(phaseOf(h, "r1", "amount")).toBe("unknown");
    h.reads[0]!.answer();
    await h.settle();
    expect(h.session.getEditing()).toEqual([]);
    expect(live(h)).toEqual({ stale: false, pendingCount: 0 });
    h.holdReads = false;
    await apply(h);
    expect(h.shown("r1", "amount")).toBe("50");
  });

  it("T-ED-13 a row read for a doubt shows what nothing has told yet; what waits goes on waiting", async () => {
    const h = await mount();
    h.emit([write(h, "r1", { due: "2027-01-01" }), write(h, "r2", { name: "Other" })]);
    write(h, "r1", { name: "Not told" }); // no patch, for example lost
    save(h, "r1", "amount", "50");
    h.saves[0]!.fail(new Error("network"));
    await h.settle();
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.session.getEditing()).toEqual([]);
    expect(h.api.getRow("r1")).toMatchObject({
      name: "Not told",
      due: "2026-12-01",
      amount: "2.00",
    });
    expect(h.api.getRow("r2")?.name).toBe("Item 2");
    expect(live(h).pendingCount).toBe(2);
  });

  it("T-ED-12 a doubt whose read fails, or finds no row, does not apply what waits", async () => {
    const h = await mount();
    save(h, "r1", "amount", "50");
    h.saves[0]!.fail(new Error("network"));
    await h.settle();
    const [row] = h.server.rows.splice(1, 1);
    h.emit([
      write(h, "r2", { name: "Other" }),
      { kind: "row-delete", rowId: "r1", row: row!, index: 1 },
    ]);
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.api.getRow("r2")?.name).toBe("Item 2");
    expect(ids(h)).toBe("r0,r1,r2,r3,r4");
    expect(phaseOf(h, "r1", "amount")).toBe("unknown");
    await apply(h);
    expect(ids(h)).toBe("r0,r2,r3,r4");
    expect(h.session.getEditing()).toEqual([]);
  });
});

it("T-ED-11 grouped: an echo after a save that was answered while the grid was stopped is passed on", async () => {
  const h = await mountCells({
    rows: 3,
    live: true,
    columns: [...itemColumns, { ...itemColumns[2]!, id: "payable" }],
  });
  h.api.setGroupBy([{ field: "status" }] as never);
  h.api.expandAllGroups();
  await h.settle();
  h.server.stream = false;
  save(h, "r1", "amount", "50");
  h.saves[0]!.handle();
  h.api.stop();
  h.saves[0]!.answer();
  await h.settle();
  h.failReads = true; // only the patch tells
  h.api.start();
  await h.settle();
  h.emit([
    { kind: "cell-update", rowId: "r1", field: "amount", value: "50", previousValue: "2.00" },
  ]);
  await h.settle();
  expect(h.shown("r1", "payable")).toBe("50");
});

describe("the user applies while an editor is open", () => {
  const typing = async (options?: HarnessOptions): Promise<H> => {
    const h = await mount(options);
    h.edit("r1", "amount", "9");
    return h;
  };
  const nothingSent = (h: H): void => expect(h.saves).toEqual([]);

  it("T-ED-15 its row moves: the editor goes along", async () => {
    const h = await typing();
    h.emit([move(h, 1, 4)]);
    await h.settle();
    expect(ids(h)).toBe("r0,r1,r2,r3,r4");
    await apply(h);
    expect(ids(h)).toBe("r0,r2,r3,r4,r1");
    expect(h.session.getView().editor?.rowId).toBe("r1");
    expect(h.session.getDraft()).toBe("9");
    nothingSent(h);
  });

  it("T-ED-16 its row is deleted, or leaves the filter: nothing happens before the apply, then it is a draft", async () => {
    const h = await typing();
    const [row] = h.server.rows.splice(1, 1);
    h.emit([{ kind: "row-delete", rowId: "r1", row: row!, index: 1 }]);
    await h.settle();
    expect(h.session.getView().editor?.rowId).toBe("r1");
    expect(h.said).toEqual([]);
    await apply(h);
    expect(h.session.getView().editor).toBeUndefined();
    expect(h.session.getView().hidden).toMatchObject([
      { rowId: "r1", text: "9", phase: "error", message: "This item was removed" },
    ]);
    nothingSent(h);
  });

  it("T-ED-14 the hint tells of a value that waits, and stays right after the apply", async () => {
    const h = await typing();
    h.emit([write(h, "r1", { amount: "7" })]);
    await h.settle();
    expect(h.session.getView().editor?.hint).toMatch(/now £7.00/);
    await apply(h);
    expect(h.session.getView().editor?.hint).toMatch(/now £7.00/);
    expect(h.session.getDraft()).toBe("9");
    nothingSent(h);
    // An editor that opens while a value waits starts from what the list shows, and says it too.
    const late = await mount();
    late.emit([write(late, "r1", { amount: "7" })]);
    await late.settle();
    late.session.beginEdit("r1", { columnId: "amount" });
    expect(late.session.getView().editor).toMatchObject({ seed: "2.00" });
    expect(late.session.getView().editor?.hint).toMatch(/now £7.00/);
  });

  it("T-ED-17 a lock that waits closes the editor with the apply", async () => {
    const h = await typing({ isRowLocked: (row) => row.locked });
    h.emit([write(h, "r1", { locked: true })]);
    await h.settle();
    expect(h.session.getView().editor?.rowId).toBe("r1");
    await apply(h);
    expect(h.session.getView().editor).toBeUndefined();
    expect(h.session.getView().marks).toMatchObject([{ text: "9" }]);
    nothingSent(h);
  });
});

describe("where the saved row goes while changes wait", () => {
  it("T-ED-15 hold: it keeps its place until the apply, then it is where the server has it", async () => {
    const h = await mount();
    h.api.setSort([{ field: "amount", direction: "asc" }]);
    await h.settle();
    h.emit([write(h, "r3", { name: "Other" })]);
    save(h, "r0", "amount", "50");
    const row = h.saves[0]!.handle();
    h.emit([move(h, 0, 4)]); // the server's list has it at the end now
    h.saves[0]!.answer(row);
    await h.settle();
    expect(ids(h)).toBe("r0,r1,r2,r3,r4");
    expect(h.api.getRow("r0")?.amount).toBe("50");
    expect(live(h)).toEqual({ stale: true, pendingCount: 2 }); // the other's value, and the move
    // The later steps build on that move.
    const [gone] = h.server.rows.splice(4, 1);
    expect(gone!.id).toBe("r0");
    h.server.rows.splice(4, 0, gone!);
    h.emit([move(h, 0, 1)]);
    await apply(h);
    expect(ids(h)).toBe("r2,r1,r3,r4,r0");
  });

  it("T-ED-16 it left the filter: it stays, and leaves with the apply", async () => {
    const h = await mount();
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    } as never);
    await h.settle();
    save(h, "r1", "status", "matched");
    const row = h.saves[0]!.handle();
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    h.saves[0]!.answer(row);
    await h.settle();
    expect(ids(h)).toBe("r0,r1,r2,r3,r4");
    expect(h.shown("r1", "status")).toBe("matched");
    expect(live(h).stale).toBe(true);
    await apply(h);
    expect(ids(h)).toBe("r0,r2,r3,r4");
    expect(h.session.getEditing()).toEqual([]);
  });

  it("T-ED-11 grouped: the value shows, and the groups are not read before the apply", async () => {
    const h = await mount();
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    h.emit([write(h, "r3", { name: "Other" })]);
    await h.settle();
    h.grouped.length = 0;
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.api.getRow("r1")?.amount).toBe("50");
    expect(h.api.getRow("r3")?.name).toBe("Item 3");
    expect(h.grouped).toEqual([]);
    await apply(h);
    expect(h.api.getRow("r3")?.name).toBe("Other");
    expect(h.api.getRow("r1")?.amount).toBe("50");
    expect(live(h).stale).toBe(false);
  });
});

it("T-ED-13 a refresh after a list that could not be read shows what waits, not the error of before", async () => {
  const h = await mount();
  h.failReads = true;
  h.api.stop();
  h.api.setAdapter(h.nextAdapter());
  h.api.setSort([{ field: "name", direction: "asc" }]);
  h.api.start();
  await h.settle();
  expect(h.api.getSnapshot().queryState.kind).toBe("error");
  h.emit([write(h, "r1", { due: "2027-01-01" })]);
  h.failReads = false;
  h.api.refresh();
  await h.settle();
  expect(h.api.getRow("r1")?.due).toBe("2027-01-01");
  expect(live(h)).toEqual({ stale: false, pendingCount: 0 });
});

describe("a column without a field, while live changes wait", () => {
  it("T-ED-13 (seed 9000258) a late answer without a row, after a colleague wrote the same: no old value without a mark", async () => {
    const alias = {
      id: "alias",
      type: "custom",
      header: "Alias",
      editable: true,
      valueGetter: (row: Item) => row.name,
    } as (typeof itemColumns)[number];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const h = await mount({
        columns: [...itemColumns, alias],
        sources: { alias: "name" },
        editors: { alias: { kind: "text" } },
      });
      h.server.stream = false;
      save(h, "r2", "alias", "Mine");
      const [late] = h.saves;
      late!.handle();
      vi.advanceTimersByTime(600_000); // no answer: given up, and the user drops the value
      await h.settle();
      h.session.discard("r2", "alias");
      h.emit([write(h, "r2", { name: "Theirs" })]); // it waits until the user applies it
      await h.settle();
      late!.answer();
      await h.settle();
      // The value of before the save is neither what the user stored nor what the server has.
      const isMarked = h.session.getView().marks.some(({ rowId }) => rowId === "r2");
      expect(isMarked || h.shown("r2", "alias") !== "Item 2").toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
