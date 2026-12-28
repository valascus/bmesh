import { describe, expect, it } from "vitest";
import {
  createGrid,
  editSeamsOf,
  gridError,
  InMemoryAdapter,
  interactionOf,
  ok,
  Operator,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { flush, itemAdapter, itemColumns, makeItems, mountCells, type Item } from "./cell.harness";
import { createEditSession } from "./cell-session";
import { createEditChannel } from "./edit-channel";

const amountOf = (h: Awaited<ReturnType<typeof mountCells>>, rowId = "r0"): unknown =>
  h.api.getRow(rowId)?.amount;

describe("starting and ending an edit", () => {
  it("T-ED-01 one gate: column, lock, isEditable and a connected adapter decide", async () => {
    const h = await mountCells({
      isRowLocked: (row) => row.locked,
      isEditable: (rowId) => rowId !== "r2",
    });
    const seams = editSeamsOf(h.api);
    expect(seams.canEdit("r0", "amount")).toBe(true);
    expect(seams.rejectReason("r0", "id")).toBe("column-not-editable");
    expect(seams.rejectReason("r2", "amount")).toBe("controller-declined");
    expect(seams.rejectReason("nope", "amount")).toBe("not-a-data-row");
    h.api.stop();
    expect(seams.canEdit("r0", "amount")).toBe(false);
  });

  it("T-ED-03 a locked row is refused with an event, whatever the trigger", async () => {
    const h = await mountCells({ isRowLocked: ({ id }) => id === "r1" });
    const rejected: unknown[] = [];
    interactionOf(h.api).events.editRejected.subscribe((event) => rejected.push(event));
    expect(h.session.beginEdit("r1", { columnId: "amount" }).ok).toBe(false);
    expect(editSeamsOf(h.api).activate("r1", "amount", "f2")).toBe(false);
    expect(rejected).toMatchObject([
      { reason: "row-locked", trigger: "api" },
      { reason: "row-locked", trigger: "f2" },
    ]);
    expect(h.session.getView().editor).toBeUndefined();
  });

  it("T-ED-04 a keystroke notifies nobody; the draft is kept", async () => {
    const h = await mountCells();
    h.session.beginEdit("r0", { columnId: "amount" });
    let notified = 0;
    h.session.subscribe(() => (notified += 1));
    for (const text of ["9", "99", "99.5"]) h.session.setDraft(text);
    expect(notified).toBe(0);
    expect(h.session.getDraft()).toBe("99.5");
    expect(h.session.getView().editor).toMatchObject({
      label: "Amount of item without a reference",
      seed: "1.00",
      kind: "money",
    });
  });

  it("T-ED-05 Escape closes without saving and gives the focus back to the cell", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "99");
    h.session.cancel();
    await h.settle();
    expect(h.saves).toHaveLength(0);
    expect(h.focused).toEqual(["r0.amount"]);
    expect(amountOf(h)).toBe("1.00");
    expect(h.requests).toHaveLength(0);
  });

  it("T-ED-04 typing and Delete start an edit only when they are asked for", async () => {
    const off = await mountCells();
    expect(editSeamsOf(off.api).activate("r0", "name", "type", "x")).toBe(false);
    const h = await mountCells({ editTriggers: ["type", "delete"] });
    const seams = editSeamsOf(h.api);
    expect(seams.activate("r0", "name", "type", "x")).toBe(true);
    expect(h.session.getView().editor?.seed).toBe("x");
  });

  it("T-ED-04 Delete opens the editor empty: Escape keeps the value, Enter saves the empty one", async () => {
    const h = await mountCells({ editTriggers: ["delete"] });
    const seams = editSeamsOf(h.api);
    expect(seams.activate("r0", "amount", "delete")).toBe(true);
    expect(h.session.getView().editor?.seed).toBe("");
    expect(h.saves).toHaveLength(0);
    h.session.cancel();
    await h.settle();
    expect(h.saves).toHaveLength(0);
    expect(amountOf(h)).toBe("1.00");
    expect(seams.activate("r0", "amount", "delete")).toBe(true);
    void h.session.commit();
    expect(h.saves.map(({ request }) => request.value)).toEqual([null]);
  });

  it("T-ED-04 starting another edit commits the first", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    h.edit("r1", "amount", "6");
    expect(h.saves.map(({ request }) => [request.rowId, request.value])).toEqual([["r0", "5"]]);
    expect(h.session.getEditing()).toEqual([
      { rowId: "r1", columnId: "amount", phase: "editing" },
      { rowId: "r0", columnId: "amount", phase: "saving" },
    ]);
  });

  it("T-ED-04 Tab opens the next editable cell, then the next row; Shift+Tab goes back", async () => {
    const h = await mountCells({ rows: 2 });
    h.session.beginEdit("r0", { columnId: "due" });
    const at = (): string | undefined => {
      const { editor } = h.session.getView();
      return editor && `${editor.rowId}.${editor.columnId}`;
    };
    void h.session.commitAndMove(1);
    expect(at()).toBe("r0.status"); // at once: the next keystroke must not get lost
    void h.session.commitAndMove(1);
    expect(at()).toBe("r1.name");
    void h.session.commitAndMove(-1);
    expect(at()).toBe("r0.status");
    h.session.beginEdit("r1", { columnId: "status" });
    void h.session.commitAndMove(1);
    expect(at()).toBeUndefined();
    expect(h.focused).toEqual(["r1.status"]);
    expect(h.saves).toHaveLength(0);
  });
});

describe("validation", () => {
  it("T-ED-08 Enter with an invalid value keeps the editor open; the next keystroke clears the error", async () => {
    const h = await mountCells({
      validateCell: (value, _row, columnId) =>
        columnId === "name" && value === "bad" ? "Pick another name" : undefined,
    });
    h.edit("r0", "amount", "1.234");
    expect(await h.session.commit("enter")).toBe(false);
    expect(h.session.getView().editor?.error).toBe("Enter a number with up to two decimal places");
    h.session.setDraft("1.23");
    expect(h.session.getView().editor?.error).toBeUndefined();
    expect(await h.session.commit("enter")).toBe(true);
    expect(h.saves[0]?.request.value).toBe("1.23");
    h.edit("r0", "name", "bad");
    expect(await h.session.commit("tab")).toBe(false);
    expect(h.session.getView().editor?.error).toBe("Pick another name");
  });

  it("T-ED-09 blur with an invalid value closes the editor and keeps the text; reopening shows it", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "12,x");
    await h.session.commit("blur");
    expect(h.focused).toEqual([]);
    expect(h.session.getView()).toMatchObject({
      editor: undefined,
      marks: [{ phase: "error", text: "12,x", message: "Enter a valid number" }],
    });
    expect(h.said).toEqual(["Enter a valid number"]);
    expect(h.saves).toHaveLength(0);
    // Another cell can be edited meanwhile.
    h.edit("r1", "amount", "3");
    h.session.cancel();
    editSeamsOf(h.api).activate("r0", "amount", "f2");
    expect(h.session.getView().editor).toMatchObject({
      seed: "12,x",
      error: "Enter a valid number",
    });
    h.session.cancel();
    expect(h.session.getView().marks).toHaveLength(1);
    expect(h.session.discard("r0", "amount")).toBe(true);
    expect(h.session.getView().marks).toHaveLength(0);
    expect(h.session.discard("r0", "amount")).toBe(false);
  });

  it("T-ED-09 an async check: Enter waits with the editor open, blur shows the cell as pending", async () => {
    const verdicts: ((message: string | undefined) => void)[] = [];
    const h = await mountCells({ validateCell: () => new Promise((r) => void verdicts.push(r)) });
    h.edit("r0", "name", "a");
    const first = h.session.commit("enter");
    expect(h.session.getView().editor?.checking).toBe(true);
    h.session.setDraft("ab"); // the user types on: the verdict about "a" no longer matters
    verdicts[0]!("taken");
    expect(await first).toBe(false);
    expect(h.session.getView().editor).toMatchObject({ error: undefined, checking: false });
    const second = h.session.commit("blur");
    expect(h.session.getView().marks).toMatchObject([{ phase: "saving", text: "ab" }]);
    expect(h.saves).toHaveLength(0);
    verdicts[1]!("taken");
    await second;
    expect(h.session.getView().marks).toMatchObject([{ phase: "error", message: "taken" }]);
  });

  it("T-ED-19 clearing a money cell saves null", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "");
    await h.session.commit("enter");
    expect(h.saves[0]?.request.value).toBeNull();
  });

  it("T-ED-28 the seed uses the decimal separator of the locale and comes back unchanged", async () => {
    const h = await mountCells();
    h.api.setLocale("de-DE");
    h.server.rows[0] = { ...h.server.rows[0]!, amount: "1234.50" };
    h.api.refresh();
    await h.settle();
    h.session.beginEdit("r0", { columnId: "amount" });
    expect(h.session.getView().editor?.seed).toBe("1234,50");
    h.session.setDraft("1.234,50");
    await h.session.commit("enter");
    expect(h.saves).toHaveLength(0); // the same amount
    h.edit("r0", "amount", "1.234");
    await h.session.commit("enter");
    expect(h.saves[0]?.request.value).toBe("1234");
  });
});

describe("saving", () => {
  it("T-ED-10 the cell shows the new value as pending until the server answers", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "1234.5");
    await h.session.commit("enter");
    expect(h.session.getView().marks).toEqual([
      {
        rowId: "r0",
        columnId: "amount",
        phase: "saving",
        text: "£1,234.50",
        label: "£1,234.50, Saving",
        message: undefined,
      },
    ]);
    expect(h.said).toEqual(["Saving"]);
    expect(editSeamsOf(h.api).getCellEditState("r0", "amount")).toMatchObject({ phase: "saving" });
  });

  it("T-ED-11 the server's row is shown in place, without a request and without a flash of the old value", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "12.5");
    await h.session.commit("enter");
    const seen: string[] = [];
    const look = (): void => void seen.push(h.shown("r0", "amount"));
    h.session.subscribe(look);
    h.api.subscribeRow("r0", look);
    const row = h.saves[0]!.handle();
    h.saves[0]!.answer({ ...row, amount: "12.50", name: "Renamed by the server" });
    await h.settle();
    expect(amountOf(h)).toBe("12.50");
    expect(h.api.getRow("r0")?.name).toBe("Renamed by the server");
    expect(seen).not.toContain("1.00");
    expect(h.session.getEditing()).toEqual([]);
    expect(h.requests).toHaveLength(0);
    expect(h.said).toEqual(["Saving", "Saved"]);
  });

  it("T-ED-11 a server that answers with nothing gets its value shown as sent", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "12.5");
    await h.session.commit("enter");
    h.saves[0]!.answer();
    await h.settle();
    expect(amountOf(h)).toBe("12.5");
  });

  it("T-ED-10 the same value in another spelling is not saved", async () => {
    const h = await mountCells();
    for (const [column, text] of [
      ["amount", "1"],
      ["amount", " 1.0 "],
      ["name", " Item 0 "],
      ["status", "open"],
    ] as const) {
      h.edit("r0", column, text);
      await h.session.commit("enter");
    }
    expect(h.saves).toHaveLength(0);
    expect(h.session.getEditing()).toEqual([]);
  });

  it("T-ED-12 a failed save keeps the value, says why, and can be sent again unchanged", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "50");
    await h.session.commit("enter");
    h.saves[0]!.fail(gridError("validation", "The period is closed"));
    await h.settle();
    expect(h.session.getView().marks).toMatchObject([
      { phase: "error", text: "£50.00", message: "Could not save: The period is closed" },
    ]);
    expect(h.said).toEqual(["Saving", "Could not save: The period is closed"]);
    expect(amountOf(h)).toBe("1.00");
    expect(h.session.isDirty("r0")).toBe(true);

    // Opening it and clicking away sends nothing; Enter does.
    editSeamsOf(h.api).activate("r0", "amount", "enter");
    expect(h.session.getView().editor?.seed).toBe("50");
    await h.session.commit("blur");
    expect(h.saves).toHaveLength(0);
    expect(h.session.getView().marks).toMatchObject([{ phase: "error" }]);
    editSeamsOf(h.api).activate("r0", "amount", "enter");
    await h.session.commit("enter");
    expect(h.saves).toHaveLength(1);
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(amountOf(h)).toBe("50");
    expect(h.session.getEditing()).toEqual([]);
  });

  it("T-ED-12 a handler that throws or rejects with nothing is a failed save", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "50");
    await h.session.commit("enter");
    h.saves[0]!.fail(undefined);
    await h.settle();
    expect(h.session.getView().marks[0]?.message).toBe("Could not save: the server gave no reason");
  });

  it("T-ED-13 saves of one cell go out one after another, and of those that wait only the newest", async () => {
    const h = await mountCells();
    for (const amount of ["5", "6", "7"]) {
      h.edit("r0", "amount", amount);
      await h.session.commit("enter");
    }
    expect(h.saves.map(({ request }) => request.value)).toEqual(["5"]);
    expect(h.shown("r0", "amount")).toBe("£7.00");
    h.saves[0]!.answer({ ...h.saves[0]!.handle(), amount: "5.00" });
    await h.settle();
    expect(h.shown("r0", "amount")).toBe("£7.00");
    // It started from the value before it, as the server spells that.
    expect(h.saves.map(({ request }) => request)).toMatchObject([{ value: "7", previous: "5.00" }]);
    expect(h.said).not.toContain("Saved");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(amountOf(h)).toBe("7");
    expect(h.session.getEditing()).toEqual([]);
    expect(h.said.at(-1)).toBe("Saved");
  });

  it("T-ED-13 the save that waits goes out after a failure too, from the value before both", async () => {
    const h = await mountCells();
    for (const amount of ["5", "6"]) {
      h.edit("r0", "amount", amount);
      await h.session.commit("enter");
    }
    h.saves[0]!.fail(new Error("no"));
    await h.settle();
    expect(h.saves.map(({ request }) => request)).toMatchObject([{ value: "6", previous: "1.00" }]);
    expect(h.said).toEqual(["Saving", "Saving"]); // the newer value decides
  });

  it("T-ED-13 going back to the value that is on its way sends nothing more", async () => {
    const h = await mountCells();
    for (const amount of ["5", "6", "5"]) {
      h.edit("r0", "amount", amount);
      await h.session.commit("enter");
    }
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.saves).toHaveLength(0);
    expect(h.session.getEditing()).toEqual([]);
    expect(amountOf(h)).toBe("5");
    // The old value over a save on its way is a change.
    for (const amount of ["9", "5"]) {
      h.edit("r0", "amount", amount);
      await h.session.commit("enter");
    }
    for (let i = 0; i < 2; i += 1) {
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
    }
    expect(h.server.rows[0]!.amount).toBe("5");
    expect(amountOf(h)).toBe("5");
  });

  it("T-ED-13 saves of two cells of a row, handled in one order and answered in the other", async () => {
    for (const handled of [
      [0, 1],
      [1, 0],
    ]) {
      for (const answered of [
        [0, 1],
        [1, 0],
      ]) {
        const h = await mountCells();
        h.edit("r0", "amount", "5");
        h.edit("r0", "name", "New");
        await h.session.commit("enter");
        const sent = [...h.saves];
        const rows: Item[] = [];
        for (const at of handled) rows[at] = sent[at]!.handle();
        for (const at of answered) {
          sent[at]!.answer(rows[at]);
          await h.settle();
        }
        expect(h.api.getRow("r0")).toMatchObject({ amount: "5", name: "New" });
      }
    }
  });

  it("T-ED-13 a field that only the server sets comes from the answer of the later save", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    h.edit("r0", "due", "2027-01-01");
    await h.session.commit("enter");
    const [first, second] = [...h.saves];
    // A rule of the server writes the name with each save.
    const handle = (save: typeof first, name: string): Item => {
      const row = { ...save!.handle(), name };
      h.server.rows[0] = row;
      return row;
    };
    const a = handle(first, "after the first");
    second!.answer(handle(second, "after the second"));
    await h.settle();
    first!.answer(a);
    await h.settle();
    expect(h.api.getRow("r0")).toMatchObject({
      amount: "5",
      due: "2027-01-01",
      name: "after the second",
    });
  });

  it("T-ED-13 an invalid value over a pending save does not hide what happens to that save", async () => {
    const start = async () => {
      const h = await mountCells();
      h.edit("r0", "amount", "5");
      await h.session.commit("enter");
      h.edit("r0", "amount", "x");
      await h.session.commit("blur");
      expect(h.session.getView().marks).toMatchObject([{ phase: "error", text: "x" }]);
      return h;
    };
    // Still on its way: dropping the invalid text shows it again.
    const pending = await start();
    pending.session.discard("r0", "amount");
    expect(pending.session.getView().marks).toMatchObject([{ phase: "saving", text: "£5.00" }]);
    pending.saves[0]!.answer(pending.saves[0]!.handle());
    await pending.settle();
    expect(pending.session.getEditing()).toEqual([]);
    expect(amountOf(pending)).toBe("5");

    // It fails under the invalid text: said at once, shown after that text is dropped.
    const failed = await start();
    failed.saves[0]!.fail(new Error("closed"));
    await failed.settle();
    expect(failed.said.at(-1)).toBe("Could not save: closed");
    expect(failed.session.getView().marks).toMatchObject([{ text: "x" }]);
    failed.session.discard("r0", "amount");
    expect(failed.session.getView().marks).toMatchObject([
      { phase: "error", text: "£5.00", message: "Could not save: closed" },
    ]);
    failed.session.discard("r0", "amount");
    // Nobody knows whether it was stored: the row is read again.
    expect(failed.session.getView().marks).toMatchObject([{ phase: "unknown", text: "£1.00" }]);
    await failed.settle();
    expect(failed.session.getView().marks).toEqual([]);

    // The old value typed over it is a change: the server is about to have 5.
    const back = await start();
    back.edit("r0", "amount", "1.00");
    await back.session.commit("enter");
    back.saves[0]!.answer(back.saves[0]!.handle());
    await back.settle();
    expect(back.saves.map(({ request }) => request.value)).toEqual(["1.00"]);

    // The pending value typed again is none.
    const same = await start();
    same.edit("r0", "amount", "5.0");
    await same.session.commit("enter");
    expect(same.saves).toHaveLength(1);
    expect(same.session.getView().marks).toMatchObject([{ phase: "saving", text: "£5.00" }]);
  });

  it("T-ED-13 an answer that never comes leaves the cell pending, and the next save waits", async () => {
    const h = await mountCells();
    for (const amount of ["5", "6"]) {
      h.edit("r0", "amount", amount);
      await h.session.commit("enter");
    }
    await h.settle();
    expect(h.session.getEditing()).toMatchObject([{ phase: "saving" }]);
    expect(h.shown("r0", "amount")).toBe("£6.00");
    expect(h.saves).toHaveLength(1);
  });
});

describe("patches, refreshes and queries around an edit", () => {
  const update = (row: Item, change: Partial<Item>) =>
    ({ kind: "row-update", rowId: row.id, row: { ...row, ...change }, previousRow: row }) as const;

  it("T-ED-13 a live patch that arrived during the save: both fields are in doubt, and the row is read once", async () => {
    for (const flushed of [true, false]) {
      const h = await mountCells({ live: true });
      h.server.stream = false;
      h.edit("r0", "amount", "5");
      await h.session.commit("enter");
      const save = h.saves[0]!;
      const answer = save.handle();
      h.server.rows[0] = { ...answer, amount: "7", name: "Other" };
      h.emit([update(answer, { amount: "7", name: "Other" })]);
      if (flushed) await h.settle();
      h.holdReads = true;
      save.answer(answer);
      await h.settle();
      // Neither field can be put in order: the answer has the old name, and may be the older one.
      expect(h.session.getEditing()).toMatchObject([
        { columnId: "amount", phase: "unknown" },
        { columnId: "name", phase: "unknown" },
      ]);
      expect(h.said).toEqual(["Saving"]);
      expect(h.reads).toHaveLength(1); // once
      h.reads[0]!.answer();
      await h.settle();
      expect(h.api.getRow("r0")).toMatchObject({ amount: "7", name: "Other" });
      expect(h.session.getEditing()).toEqual([]);
      expect(h.said.at(-1)).toBe("The server has £7.00");
    }
  });

  it("T-ED-13 a refresh that was read before the save does not bring the old value back", async () => {
    const h = await mountCells();
    h.holdReads = true;
    h.api.refresh();
    await h.settle();
    for (const read of h.reads) read.read(); // the server reads the old rows
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    for (const read of h.reads.slice()) read.answer();
    await h.settle();
    expect(amountOf(h)).toBe("5");
  });

  it("T-ED-13 rows that were asked for after the save and answered before it are newer", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    const save = h.saves[0]!;
    const answer = save.handle();
    h.server.rows[0] = { ...answer, amount: "7" };
    h.api.refresh();
    await h.settle();
    save.answer(answer);
    await h.settle();
    expect(amountOf(h)).toBe("7");
  });

  it("T-ED-14 a live lock closes the editor and says so", async () => {
    const h = await mountCells({ live: true, isRowLocked: ({ locked }) => locked });
    h.edit("r0", "amount", "5");
    h.emit([update(h.server.rows[0]!, { locked: true })]);
    await h.settle();
    expect(h.session.getView().editor).toBeUndefined();
    expect(h.said).toEqual(["This item can no longer be edited"]);
    expect(h.saves).toHaveLength(0);
  });

  it("T-ED-14 a live change of the cell keeps the typed value and shows a hint", async () => {
    const h = await mountCells({ live: true });
    h.edit("r0", "amount", "5");
    h.emit([update(h.server.rows[0]!, { amount: "7" })]);
    await h.settle();
    expect(h.session.getDraft()).toBe("5");
    expect(h.session.getView().editor?.hint).toBe("Changed by someone else: now £7.00");
    await h.session.commit("enter");
    expect(h.saves[0]?.request).toMatchObject({ value: "5", previous: "1.00" });
  });

  it("T-ED-14 typing the old value back over someone else's change saves it", async () => {
    const h = await mountCells({ live: true });
    h.edit("r0", "amount", "1.00");
    h.emit([update(h.server.rows[0]!, { amount: "7" })]);
    await h.settle();
    await h.session.commit("enter");
    expect(h.saves[0]?.request).toMatchObject({ value: "1.00", previous: "1.00" });
    const same = await mountCells({ live: true });
    same.edit("r0", "amount", "7");
    same.emit([update(same.server.rows[0]!, { amount: "7" })]);
    await same.settle();
    await same.session.commit("enter");
    expect(same.saves).toHaveLength(0); // it is that already
  });

  it("T-ED-18 a deleted row closes its editor; what was entered there is kept and listed", async () => {
    const h = await mountCells({ live: true });
    h.edit("r0", "name", "x");
    await h.session.commit("enter");
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    h.edit("r0", "amount", "5");
    const [row] = h.server.rows.splice(0, 1);
    h.emit([{ kind: "row-delete", rowId: "r0", row: row!, index: 0 }]);
    await h.settle();
    expect(h.session.getView().editor).toBeUndefined();
    expect(h.said).toContain("This item was removed");
    expect(h.saves).toHaveLength(0);
    const { hidden } = h.session.getView();
    expect(hidden).toMatchObject([
      { label: "Name of item without a reference", text: "x", phase: "error" },
      { text: "5", phase: "error", message: "This item was removed" },
    ]);
    for (const { id } of hidden) h.session.dismiss(id);
    expect(h.session.getView().hidden).toEqual([]);
  });

  it("T-ED-07 a sort, a scroll and a refresh keep the open editor and the typed value", async () => {
    const h = await mountCells({ rows: 300 });
    h.edit("r0", "amount", "5");
    h.api.setSort([{ field: "name", direction: "asc" }]);
    await h.settle();
    h.api.refresh();
    await h.settle();
    h.api.setViewport({ scrollTop: 6_000 });
    await h.settle();
    expect(h.session.getView().editor).toMatchObject({ rowId: "r0", columnId: "amount" });
    expect(h.session.getDraft()).toBe("5");
    expect(h.api.getRow("r0")).toBeDefined();
    expect(h.saves).toHaveLength(0);
  });

  it("T-ED-07 a filter that takes the row away, and hiding the column, send nothing and keep the text", async () => {
    const filtered = await mountCells();
    filtered.edit("r0", "amount", "5");
    filtered.api.setFilter({
      kind: "predicate",
      predicate: { field: "name", op: Operator.Eq, value: "Item 3" },
    } as never);
    await filtered.settle();
    expect(filtered.saves).toHaveLength(0);
    expect(filtered.session.getView().hidden).toMatchObject([{ text: "5", phase: "draft" }]);
    expect(filtered.said.at(-1)).toBe("1 change that is not on screen is not saved");
    // The user goes on elsewhere: what nobody can see is not sent, and not lost either.
    filtered.edit("r3", "name", "x");
    filtered.session.cancel();
    expect(filtered.saves).toHaveLength(0);
    filtered.api.setFilter(undefined);
    await filtered.settle();
    expect(filtered.session.getView()).toMatchObject({
      marks: [{ rowId: "r0", phase: "draft", text: "5", message: "Not saved yet" }],
      hidden: [],
    });
    editSeamsOf(filtered.api).activate("r0", "amount", "f2");
    await filtered.session.commit("enter");
    expect(filtered.saves.map(({ request }) => request.value)).toEqual(["5"]);

    const column = await mountCells();
    column.edit("r0", "amount", "5");
    column.api.setColumnVisibility("amount", false);
    expect(column.session.getDraft()).toBe("5");
    expect(column.session.getView().hidden).toHaveLength(1);
    column.session.dismiss(column.session.getView().hidden[0]!.id);
    expect(column.session.getView().hidden).toEqual([]);
    expect(column.saves).toHaveLength(0);
    expect(column.requests).toHaveLength(0);
  });

  it("T-ED-07 an editor that the app opens, or a detach, does not commit for the user", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    expect(h.session.beginEdit("r1", { columnId: "amount" }).ok).toBe(true);
    expect(h.saves).toHaveLength(0);
    h.session.setDraft("6");
    h.session.attach()();
    h.session.attach();
    expect(h.saves).toHaveLength(0);
    expect(h.session.getView().marks).toMatchObject([
      { rowId: "r0", phase: "draft", text: "5" },
      { rowId: "r1", phase: "draft", text: "6" },
    ]);
    expect(h.session.isDirty("r1")).toBe(true);
    expect(h.session.discard("r1", "amount")).toBe(true);
    expect(h.session.isDirty("r1")).toBe(false);
  });

  it("T-ED-07 pending and failed saves survive a sort, a filter and a detach", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    h.edit("r1", "amount", "x");
    await h.session.commit("blur");
    h.api.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    const detach = h.session.attach();
    detach();
    h.session.attach();
    expect(h.session.getEditing()).toMatchObject([
      { rowId: "r0", phase: "saving" },
      { rowId: "r1", phase: "error" },
    ]);
    expect(editSeamsOf(h.api).getCellEditState("r1", "amount")).toMatchObject({ phase: "error" });
  });

  it("T-ED-07 setAdapter forgets every edit, and the old adapter's answer changes nothing", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    h.edit("r1", "amount", "6");
    const rows = makeItems(5).map((row) => ({ ...row, amount: "100.00" }));
    const next = itemAdapter(() => Promise.resolve(ok({ kind: "flat", rows, totalCount: 5 })));
    expect(h.api.setAdapter(h.channel.connect(next)).ok).toBe(true);
    // No cell has a mark; `getEditing` has what is listed.
    expect(h.session.getView().marks).toEqual([]);
    expect(h.session.getEditing()).toMatchObject([
      { rowId: "r0", phase: "saving" },
      { rowId: "r1", phase: "draft" },
    ]);
    expect(h.said.at(-1)).toBe("Your change was not saved");
    h.saves[0]!.answer({ ...h.server.rows[0]!, amount: "5" });
    await h.settle();
    expect(amountOf(h)).toBe("100.00");
    expect(editSeamsOf(h.api).canEdit("r0", "amount")).toBe(true);
    // A save that was sent may well be stored: nothing is said about it.
    h.said.length = 0;
    h.edit("r0", "amount", "8");
    await h.session.commit("enter");
    h.said.length = 0;
    expect(h.api.setAdapter(itemAdapter(() => new Promise(() => {}))).ok).toBe(true);
    expect(h.said).toEqual([]);
    expect(editSeamsOf(h.api).canEdit("r0", "amount")).toBe(false); // not connected
  });

  it("T-ED-07 destroying the grid during a save aborts nothing and throws nothing", async () => {
    const h = await mountCells();
    h.edit("r0", "amount", "5");
    await h.session.commit("enter");
    h.edit("r1", "amount", "6");
    h.api.destroy();
    expect(h.saves[0]!.request.signal.aborted).toBe(false);
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.session.getEditing()).toMatchObject([{ rowId: "r1", phase: "draft" }]); // it is listed

    const own = await mountCells();
    own.edit("r0", "amount", "5");
    await own.session.commit("enter");
    own.session.destroy();
    expect(own.saves[0]!.request.signal.aborted).toBe(true);
  });
});

describe("where the row stays after a save (OD-6)", () => {
  const ids = (h: Awaited<ReturnType<typeof mountCells>>) => h.api.getSnapshot().rowIdByIndex;
  const byAmount = [{ field: "amount" as const, direction: "asc" as const }];

  it("T-ED-15 hold: the row keeps its place without a request, until the next refresh", async () => {
    const h = await mountCells({ rows: 5 });
    h.api.setSort(byAmount);
    await h.settle();
    h.requests.length = 0;
    h.edit("r0", "amount", "99");
    await h.session.commit("enter");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(ids(h)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    expect(amountOf(h)).toBe("99");
    expect(h.requests).toHaveLength(0);
    h.api.refresh();
    await h.settle();
    expect(ids(h)).toEqual(["r1", "r2", "r3", "r4", "r0"]);
  });

  it("T-ED-15 hold: a live move goes through under an editor, and not for a saved row", async () => {
    const move = { kind: "row-move", rowId: "r0", fromIndex: 0, toIndex: 4 } as const;
    const reorder = (h: Awaited<ReturnType<typeof mountCells>>): void => {
      h.server.rows.push(...h.server.rows.splice(0, 1));
    };
    const typing = await mountCells({ rows: 5, live: true });
    typing.edit("r0", "amount", "99");
    reorder(typing);
    typing.emit([move]);
    await typing.settle();
    expect(ids(typing)[4]).toBe("r0");
    expect(typing.session.getView().editor?.rowId).toBe("r0");
    expect(typing.session.getDraft()).toBe("99");

    for (const isAnswered of [false, true]) {
      const saved = await mountCells({ rows: 5, live: true });
      saved.edit("r0", "amount", "99");
      await saved.session.commit("enter");
      const answer = saved.saves[0]!.handle();
      if (isAnswered) saved.saves[0]!.answer(answer);
      await saved.settle();
      reorder(saved);
      saved.emit([move]);
      if (!isAnswered) saved.saves[0]!.answer(answer);
      await saved.settle();
      expect(ids(saved)[0]).toBe("r0");
      expect(amountOf(saved)).toBe("99");
      saved.api.refresh();
      await saved.settle();
      expect(ids(saved)[4]).toBe("r0");
    }
  });

  it("T-ED-15 hold: after its block was read again the row shows once (E-152)", async () => {
    const h = await mountCells({ rows: 400 });
    h.api.setSort(byAmount);
    await h.settle();
    h.edit("r0", "amount", "120.5"); // its place is now in the third block
    await h.session.commit("enter");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    const loaded = (): number => h.api.getLoadedRowIds().filter((id) => id === "r0").length;
    expect(loaded()).toBe(1);
    for (const scrollTop of [2_000, 4_000, 8_000, 3_500]) {
      h.api.setViewport({ scrollTop });
      await h.settle();
      expect(ids(h).filter((id) => id === "r0").length).toBeLessThanOrEqual(1);
      const shown = ids(h);
      expect(new Set(shown).size).toBe(shown.length);
    }
    h.api.setViewport({ scrollTop: 0 });
    h.api.refresh();
    await h.settle();
    h.api.setViewport({ scrollTop: 3_500 });
    await h.settle();
    expect(ids(h).filter((id) => id === "r0")).toHaveLength(1);
    expect(amountOf(h)).toBe("120.5");
  });

  it("T-ED-16 a live delete during the save: a row that was deleted goes, one that left the filter stays", async () => {
    for (const filtered of [true, false]) {
      const h = await mountCells({ rows: 5, live: true });
      if (filtered) {
        h.api.setFilter({
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "open" },
        } as never);
        await h.settle();
      }
      h.edit("r0", "status", "matched");
      await h.session.commit("enter");
      const answer = h.saves[0]!.handle();
      if (!filtered) h.server.rows.splice(0, 1);
      h.emit([{ kind: "row-delete", rowId: "r0", row: answer, index: 0 }]);
      await h.settle();
      const { hidden, marks } = h.session.getView();
      expect(filtered ? marks : hidden).toMatchObject([{ rowId: "r0", phase: "saving" }]);
      expect(ids(h).includes("r0")).toBe(filtered);
      h.saves[0]!.answer(answer);
      await h.settle();
      expect(h.session.getView().hidden).toEqual([]);
      expect(ids(h).includes("r0")).toBe(filtered);
      if (filtered) {
        expect(h.session.getView().marks).toMatchObject([{ rowId: "r0", phase: "outside" }]);
        expect(h.said.at(-1)).toBe("Saved. Item no longer matches the filter");
      } else expect(h.said.at(-1)).toBe("This item was removed");
    }
  });

  it("T-ED-16 move: one refresh places the row, once no editor is open", async () => {
    const h = await mountCells({ rows: 5, afterEdit: "move" });
    h.api.setSort(byAmount);
    await h.settle();
    h.requests.length = 0;
    h.edit("r0", "amount", "99");
    void h.session.commitAndMove(1);
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.requests).toHaveLength(0);
    expect(ids(h)[0]).toBe("r0");
    h.session.cancel();
    await h.settle();
    expect(h.requests).toHaveLength(1);
    expect(ids(h)[4]).toBe("r0");
    expect(h.api.getSnapshot().focusedCell?.rowId).toBe("r0");
  });

  it("T-ED-16 move: a row that leaves the filter is announced", async () => {
    const h = await mountCells({ rows: 5, afterEdit: "move" });
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    } as never);
    await h.settle();
    h.edit("r0", "status", "matched");
    await h.session.commit("enter");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(ids(h)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(h.said.at(-1)).toBe("Saved. Item no longer matches the filter");
  });
});

it("T-ED-01 the wrapper keeps an adapter's own methods and identity", async () => {
  class Own {
    readonly columns = itemColumns;
    readonly capabilities = {} as never;
    #calls = 0;
    getRows(): never {
      this.#calls += 1;
      return undefined as never;
    }
    calls(): number {
      return this.#calls;
    }
  }
  const h = await mountCells({ attach: false });
  const own = new Own();
  const wrapped = h.channel.connect(own as never) as unknown as Own;
  wrapped.getRows();
  expect(wrapped.calls()).toBe(1);
  expect(h.channel.connect(own as never)).toBe(wrapped);
  expect("subscribe" in wrapped).toBe(true);
});

it("T-ED-02, T-ED-11 a grouped view: group rows have no editor, and a save reads the groups once", async () => {
  // A server of plain requests: the memory adapter without its live updates.
  const make = (rows: readonly Item[]) =>
    new InMemoryAdapter<Item>({ rows, columns: itemColumns, getRowId: ({ id }) => id });
  let memory = make(makeItems(6));
  const asked: (string | undefined)[] = [];
  const channel = createEditChannel<Item>();
  const scheduler = createManualScheduler();
  const api = createGrid<Item>({
    adapter: channel.connect({
      columns: itemColumns,
      capabilities: memory.capabilities,
      getRows: (query, ctx) => {
        asked.push(ctx?.reason?.kind);
        return memory.getRows(query);
      },
      getGroupChildren: (request) => {
        asked.push(request.reason?.kind);
        return memory.getGroupChildren(request);
      },
    }),
    getRowId: ({ id }) => id,
    scheduler,
  });
  let answer: (row: Item) => void = () => {};
  const session = createEditSession<Item>({
    api,
    channel,
    mode: "cell",
    onCellEdit: () => new Promise((resolve) => void (answer = resolve)),
  });
  session.attach();
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      scheduler.tick();
      await flush();
    }
  };
  await settle();
  api.setGroupBy([{ field: "status" }] as never);
  await settle();
  api.expandAllGroups();
  await settle();
  const seams = editSeamsOf(api);
  const group = api.getSnapshot().rows.find(({ kind }) => kind === "group")!;
  expect(seams.rejectReason(group.rowId!, "amount")).toBe("not-a-data-row");
  asked.length = 0;
  session.beginEdit("r0", { columnId: "amount" });
  session.setDraft("77");
  await session.commit("enter");
  await settle();
  expect(asked).toHaveLength(0); // an edit on its way asks for nothing
  const seen = new Set<string>();
  api.subscribe(() => {
    const [mark] = session.getView().marks;
    seen.add(mark ? mark.text : String(api.getRow("r0")?.amount));
  });
  const saved = { ...makeItems(1)[0]!, amount: "77" };
  memory = make([saved, ...makeItems(6).slice(1)]);
  answer(saved);
  await settle();
  await settle();
  expect(api.getRow("r0")?.amount).toBe("77");
  expect(session.getEditing()).toEqual([]);
  expect(seen).not.toContain("1.00");
  expect(asked.every((kind) => kind === "invalidate")).toBe(true);
  api.destroy();
});

it("T-ED-07 a save that is answered while the grid is stopped shows after the next start", async () => {
  const h = await mountCells();
  h.edit("r0", "amount", "5");
  await h.session.commit("enter");
  h.api.stop();
  h.saves[0]!.answer(h.saves[0]!.handle());
  await h.settle();
  expect(h.session.getEditing()).toMatchObject([{ phase: "unknown" }]);
  h.api.start();
  await h.settle();
  expect(h.session.getEditing()).toEqual([]);
  expect(amountOf(h)).toBe("5");
});
