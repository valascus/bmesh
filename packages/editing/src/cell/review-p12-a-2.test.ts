/** Second adversarial review of P12 cell mode: each test states a rule; a red one is a bug. */
import { describe, expect, it } from "vitest";
import {
  createGrid,
  defaultInMemoryCapabilities,
  editSeamsOf,
  gridError,
  err,
  ok,
  Operator,
  type Adapter,
  type LivePatch,
  type PatchObserver,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { createEditSession } from "./cell-session";
import { createEditChannel } from "./edit-channel";
import {
  flush,
  itemColumns,
  makeItems,
  mountCells,
  type CellHarness,
  type Item,
} from "./cell.harness";

const patchOf = (h: CellHarness, rowId: string, change: Partial<Item>): LivePatch<Item> => {
  const at = h.server.rows.findIndex(({ id }) => id === rowId);
  const before = h.server.rows[at]!;
  const row = { ...before, ...change };
  h.server.rows[at] = row;
  return { kind: "row-update", rowId, row, previousRow: before };
};
const markOn = (h: CellHarness, rowId: string, columnId: string) =>
  h.session.getView().marks.find((m) => m.rowId === rowId && m.columnId === columnId);
const save = async (h: CellHarness, rowId: string, columnId: string, value: string) => {
  h.edit(rowId, columnId, value);
  await h.session.commit("enter");
  const [pending] = h.saves;
  const row = pending!.handle();
  pending!.answer(row);
  await h.settle();
};

describe("review 2: patches", () => {
  it("R2-01 grouped: someone else's change of a cell that was saved once reaches the grid", async () => {
    const h = await mountCells({ live: true, rows: 4 });
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    await save(h, "r1", "status", "matched");
    await h.settle();
    h.grouped.length = 0;
    h.emit([patchOf(h, "r1", { status: "open" })]);
    await h.settle();
    expect(h.grouped.length).toBeGreaterThan(0);
    expect(h.api.getRow("r1")?.status).toBe("open");
  });

  it("R2-01b the same for a row that was not edited (control)", async () => {
    const h = await mountCells({ live: true, rows: 4 });
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    await save(h, "r1", "status", "matched");
    h.grouped.length = 0;
    h.emit([patchOf(h, "r2", { status: "matched" })]);
    await h.settle();
    expect(h.grouped.length).toBeGreaterThan(0);
    expect(h.api.getRow("r2")?.status).toBe("matched");
  });

  it("R2-02 a patch from before the save that arrives after its answer, no echo to the writer", async () => {
    const h = await mountCells({ live: true });
    h.server.stream = false; // others hear of a write, its writer does not
    const late = patchOf(h, "r0", { amount: "7.00" }); // written first, still on its way
    await save(h, "r0", "amount", "5"); // the server ends with 5
    expect(h.server.rows[0]!.amount).toBe("5");
    h.emit([late]);
    await h.settle();
    const mark = markOn(h, "r0", "amount");
    const isMarked = mark !== undefined && mark.phase !== "saved";
    expect(isMarked || h.shown("r0", "amount").includes("5")).toBe(true);
  });

  it("R2-03 the echo of save 1 that arrives after the answer of save 2 is not shown as the value", async () => {
    const h = await mountCells({ live: true });
    h.server.stream = false;
    await save(h, "r0", "amount", "5");
    await save(h, "r0", "amount", "6");
    h.emit([
      { kind: "cell-update", rowId: "r0", field: "amount", value: "5", previousValue: "1.00" },
    ]);
    await h.settle();
    const mark = markOn(h, "r0", "amount");
    const isMarked = mark !== undefined && mark.phase !== "saved";
    expect(isMarked || h.shown("r0", "amount").includes("6")).toBe(true);
  });

  it("R2-04 a row patch whose previousRow is the row itself: the saved value does not cover the new one", async () => {
    const h = await mountCells({ live: true });
    await save(h, "r0", "amount", "5");
    const patch = patchOf(h, "r0", { amount: "7.00" }) as Extract<
      LivePatch<Item>,
      { kind: "row-update" }
    >;
    h.emit([{ ...patch, previousRow: patch.row }]);
    await h.settle();
    expect(h.api.getRow("r0")?.amount).toBe("7.00");
    expect(h.shown("r0", "amount")).toContain("7.00");
  });

  it("R2-05 delete, insert, delete in one batch: the row is gone and its editor closes", async () => {
    const h = await mountCells({ live: true });
    h.edit("r1", "amount", "9");
    const row = h.server.rows[1]!;
    h.server.rows.splice(1, 1);
    h.emit([
      { kind: "row-delete", rowId: "r1", row, index: 1 },
      { kind: "row-insert", rowId: "r1", row, index: 1 },
      { kind: "row-delete", rowId: "r1", row, index: 1 },
    ]);
    await h.settle();
    expect(h.session.getView().editor).toBeUndefined();
  });

  it("R2-06 a held row's old move is not applied after the row was deleted and inserted again", async () => {
    const h = await mountCells({ live: true, rows: 10 });
    await save(h, "r1", "amount", "5");
    h.emit([{ kind: "row-move", rowId: "r1", fromIndex: 1, toIndex: 8 }]); // held
    const row = h.server.rows[1]!;
    h.server.rows.splice(1, 1);
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.server.rows.splice(1, 0, row);
    h.emit([{ kind: "row-insert", rowId: "r1", row, index: 1 }]);
    await h.settle();
    const before = h.api.getSnapshot().rowIdByIndex.join();
    h.holdReads = true;
    h.edit("r3", "name", "x");
    h.session.cancel();
    await h.settle();
    expect(h.api.getSnapshot().rowIdByIndex.join()).toBe(before);
  });

  it("R2-07 a value that waited in a grouped view, detached and ungrouped meanwhile", async () => {
    const h = await mountCells({ live: true, rows: 4 });
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    h.edit("r1", "amount", "5");
    await h.session.commit("enter");
    h.emit([patchOf(h, "r1", { name: "A" })]); // waits for the save
    const detach = h.session.attach();
    detach();
    h.api.setGroupBy([]);
    await h.settle();
    h.emit([patchOf(h, "r1", { name: "B" })]);
    await h.settle();
    const [pending] = h.saves;
    pending!.answer(pending!.handle());
    await h.settle();
    h.session.attach();
    await h.settle();
    expect(h.api.getRow("r1")?.name).toBe("B");
  });
});

describe("review 2: ways out", () => {
  it("R2-08 a cell in doubt whose read fails while its row is off screen has a way out", async () => {
    let reject!: (error: Error) => void;
    const h = await mountCells({ readRow: () => new Promise((_, no) => void (reject = no)) });
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    h.saves[0]!.fail(new Error("network"));
    await h.settle();
    h.session.discard("r0", "amount"); // may be stored: doubt, and a read
    await h.settle();
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "name", op: Operator.Eq, value: "Item 3" },
    } as never);
    await h.settle();
    reject(new Error("network"));
    await h.settle();
    // "Checking what the server has", but nothing is on its way, and there is no button for it.
    for (const { id } of h.session.getView().hidden) h.session.dismiss(id);
    expect(h.session.getView().hidden).toEqual([]);
  });

  it("R2-09 a save without an answer: the user can take back the value that waits behind it", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    h.edit("r0", "amount", "6");
    await h.session.commit("enter");
    expect(h.session.discard("r0", "amount")).toBe(true);
  });

  it("R2-10 Saved is said only when the saved value is on screen: an editor is open over it", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    h.edit("r0", "amount", "8");
    h.said.length = 0;
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.said.filter((text) => /saved/i.test(text))).toEqual([]);
  });

  it("R2-11 discarding the typed text off screen does not drop the failed save under it", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    h.edit("r0", "amount", "6");
    h.api.setColumnVisibility("amount", false);
    await h.settle();
    const [entry] = h.session.getView().hidden;
    expect(entry!.text).toBe("6");
    h.session.dismiss(entry!.id);
    await h.settle();
    expect(h.session.getView().hidden.map(({ text }) => text)).not.toEqual([]);
  });

  it("R2-12 a row that is locked while an async check runs is not saved", async () => {
    let settle!: (message?: string) => void;
    const h = await mountCells({
      live: true,
      isRowLocked: (row) => row.locked,
      validateCell: () => new Promise<string | undefined>((resolve) => void (settle = resolve)),
    });
    h.edit("r0", "amount", "5");
    void h.session.commit("blur");
    h.emit([patchOf(h, "r0", { locked: true })]);
    await h.settle();
    settle();
    await h.settle();
    expect(h.saves.length).toBe(0);
  });
});

describe("review 2: values", () => {
  it("R2-13 a failed value opened again after a change of locale is the same number", async () => {
    const columns = itemColumns.map((c) =>
      c.id === "amount"
        ? { id: "amount", field: "amount", type: "number", header: "Amount", editable: true }
        : c,
    ) as typeof itemColumns;
    const h = await mountCells({ columns });
    h.api.setLocale("de-DE");
    h.edit("r0", "amount", "1.234"); // one thousand two hundred and thirty-four
    await h.session.commit("enter");
    expect(h.saves[0]!.request.value).toBe("1234");
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    h.api.setLocale("en-GB");
    await h.settle();
    editSeamsOf(h.api).activate("r0", "amount", "f2");
    await h.session.commit("enter"); // nothing typed: send the failed value again
    expect(h.saves[0]?.request.value).toBe("1234");
  });

  it("R2-14 a custom editor that hands back the exact decimal it was given, in de-DE", async () => {
    const columns = itemColumns.map((c) =>
      c.id === "amount"
        ? { id: "amount", field: "amount", type: "number", header: "Amount", editable: true }
        : c,
    ) as typeof itemColumns;
    const h = await mountCells({ columns });
    h.api.setLocale("de-DE");
    editSeamsOf(h.api).activate("r0", "amount", "f2");
    expect(h.session.getView().editor!.value).toBe("1.00"); // exact, not in the locale
    h.session.setDraft("1.125"); // in the same form
    const isValid = await h.session.commit("enter");
    expect(isValid ? h.saves[0]!.request.value : "1.125").toBe("1.125");
  });
});

describe("review 2: the channel", () => {
  const plainAdapter = (rows: () => Item[], log: string[], fail: () => boolean): Adapter<Item> => ({
    columns: itemColumns,
    capabilities: defaultInMemoryCapabilities(),
    getRows(query) {
      log.push(query.filter?.kind ?? "rows");
      if (fail()) return Promise.resolve(err(gridError("network", "down")));
      const all = rows();
      const offset = query.range.kind === "offset" ? query.range.offset : 0;
      return Promise.resolve(
        ok({
          kind: "flat",
          rows: all.slice(offset, offset + query.range.limit),
          totalCount: all.length,
        }),
      );
    },
  });
  const start = async (adapter: Adapter<Item>) => {
    const scheduler = createManualScheduler();
    const api = createGrid<Item>({ adapter, getRowId: ({ id }) => id, scheduler });
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 30; i += 1) {
        scheduler.tick();
        await flush();
        if (scheduler.pendingFrameCount() === 0) return;
      }
    };
    await settle();
    return { api, settle };
  };

  it("R2-15 a frozen adapter works", async () => {
    const log: string[] = [];
    const channel = createEditChannel<Item>();
    const adapter = Object.freeze(
      plainAdapter(
        () => makeItems(3),
        log,
        () => false,
      ),
    );
    const { api } = await start(channel.connect(adapter));
    expect(api.getSnapshot().rows.length).toBe(3);
  });

  it("R2-16 stop and start ask for the same with and without the channel", async () => {
    const counts: number[] = [];
    for (const isConnected of [false, true]) {
      const log: string[] = [];
      const adapter = plainAdapter(
        () => makeItems(3),
        log,
        () => false,
      );
      const { api, settle } = await start(
        isConnected ? createEditChannel<Item>().connect(adapter) : adapter,
      );
      log.length = 0;
      api.stop();
      await settle();
      api.start();
      await settle();
      counts.push(log.length);
    }
    expect(counts[1]).toBe(counts[0]);
  });

  it("R2-17 a live delete that waited for the editor is not lost when a refresh fails", async () => {
    const run = async (isEditing: boolean): Promise<boolean> => {
      let rows = makeItems(5);
      let down = false;
      let observer: PatchObserver<Item> | undefined;
      const channel = createEditChannel<Item>();
      const adapter: Adapter<Item> = {
        ...plainAdapter(
          () => rows,
          [],
          () => down,
        ),
        subscribe(next) {
          observer = next;
          return () => {};
        },
      };
      const { api, settle } = await start(channel.connect(adapter));
      const session = createEditSession<Item>({
        api,
        channel,
        mode: "cell",
        onCellEdit: () => Promise.resolve(),
      });
      session.attach();
      if (isEditing) session.beginEdit("r0", { columnId: "name" });
      const gone = rows[3]!;
      rows = rows.filter((row) => row !== gone);
      down = true;
      observer!.onPatches!([{ kind: "row-delete", rowId: "r3", row: gone, index: 3 }]);
      await settle();
      api.refresh();
      await settle();
      session.cancel();
      await settle();
      return api.getSnapshot().rowIdByIndex.includes("r3");
    };
    expect(await run(false)).toBe(false);
    expect(await run(true)).toBe(false);
  });
});
