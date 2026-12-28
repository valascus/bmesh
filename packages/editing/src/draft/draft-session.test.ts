/** Creating items (§8.12), without a screen: T-CR-01 to T-CR-14 and what comes late or never. */
import { gridError } from "@bmesh/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush } from "../cell/cell.harness";
import { createDraftStore } from "../draft-store";
import { emptyThing, mountDrafts, type Thing } from "./draft.harness";

const lost = gridError("network", "The line broke.");
const refusal = gridError("validation", "The period is closed.");

describe("drafts", () => {
  it("T-CR-01 a draft is added at the end, gets the focus, and an error comes at the limit", async () => {
    const t = await mountDrafts({ drafts: { maxDrafts: 2 } });
    const [a, b] = [t.add(), t.add()];
    expect(t.session.getView().draftIds).toEqual([a, b]);
    expect(t.focused).toEqual([`${a}.`, `${b}.`]);
    expect(t.session.addDraft()).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(t.session.duplicateDraft(a).ok).toBe(false);
    expect(t.said.at(-1)).toBe("At most 2 drafts can be created at once.");
    expect(t.requests).toEqual([]);
  });

  it("T-CR-02 drafts are in no query, count, selection or export, only in the row numbers", async () => {
    const t = await mountDrafts();
    const before = JSON.stringify([t.api.getState(), t.api.getViewState()!]);
    t.add({ name: "Rent" });
    await t.settle();
    expect(JSON.stringify([t.api.getState(), t.api.getViewState()!])).toBe(before);
    expect(t.api.getSnapshot().totalCount).toBe(10);
    expect(t.api.getLoadedRowIds()).toHaveLength(10);
    expect(t.api.getSnapshot().drafts).toMatchObject({ count: 1 });
    t.session.attach()();
    expect(t.api.getSnapshot().drafts).toBeUndefined();
    expect(t.requests).toEqual([]);
  });

  it("T-CR-03, E-160 a required column shows while drafts exist, and only then", async () => {
    const t = await mountDrafts();
    t.api.setColumnVisibility("name", false);
    t.api.setColumnVisibility("note", false);
    const changes: unknown[] = [];
    t.api.events.columnsChange.subscribe((event) => changes.push(event));
    const saved = JSON.stringify(t.api.getViewState()!);
    const visible = () => t.api.getSnapshot().columnLayout.visibleMain.map(({ id }) => id);
    const id = t.add();
    expect(visible()).toContain("name");
    expect(visible()).not.toContain("note");
    expect(t.session.getView().forcedColumns).toEqual(["name"]);
    expect(t.api.setColumnVisibility("name", false)).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    expect(JSON.stringify(t.api.getViewState()!)).toBe(saved);
    t.session.removeDraft(id);
    expect(visible()).not.toContain("name");
    expect(changes).toEqual([]);
    expect(t.requests).toEqual([]);
  });

  it("T-CR-04 duplicate copies also what is no value yet; remove and discard", async () => {
    const confirmDiscard = vi.fn(async () => false);
    const t = await mountDrafts({ confirmDiscard });
    const id = t.add({ name: "Rent", amount: "12,3x" });
    const copy = t.session.duplicateDraft(id);
    expect(copy.ok && t.texts(copy.value)).toMatchObject({ name: "Rent", amount: "12,3x" });
    const empty = t.add();
    expect(t.session.removeDraft(empty)).toBe(true);
    expect(await t.session.discard()).toBe(false);
    expect(confirmDiscard).toHaveBeenCalledWith([id, copy.ok && copy.value]);
    expect(t.session.getView().draftIds).toHaveLength(2);
    confirmDiscard.mockImplementation(async () => {
      t.session.setText(id, "name", "Typed while asked");
      return true;
    });
    expect(await t.session.discard()).toBe(false);
    confirmDiscard.mockResolvedValue(true);
    expect(await t.session.discard()).toBe(true);
    expect(t.session.getView().draftIds).toEqual([]);
    expect(t.api.getSnapshot().drafts).toBeUndefined();
  });

  it("T-CR-01 the text stays as it was typed; the row has the value under its field", async () => {
    const t = await mountDrafts({ locale: "de-DE" });
    const id = t.add({ name: " Miete ", amount: "1.234,5", due: "3.4.2027" });
    t.session.setValue(id, "status", "open");
    expect(t.texts(id)).toMatchObject({
      name: " Miete ",
      amount: "1.234,5",
      due: "3.4.2027",
      status: "open",
    });
    expect(t.source.getRow(id)).toMatchObject({
      title: "Miete",
      amount: "1234.5",
      due: "2027-04-03",
      status: "open",
      side: "A",
    });
    t.api.setLocale("en-GB");
    expect(t.texts(id)).toMatchObject({ amount: "1234.5", due: "2027-04-03" });
    expect(t.session.setText(id, "side", "B")).toBe(false); // fixed by the grid
    expect(t.session.setText(id, "id", "x")).toBe(false);
  });

  it("T-CR-01 only the field that changed is told, and the grid hears nothing of it", async () => {
    const t = await mountDrafts({
      drafts: { dependencies: { status: (row) => ({ note: `is ${row.status}` }) } },
    });
    const [a, b] = [t.add(), t.add()];
    const told: string[] = [];
    for (const id of [a, b])
      for (const column of ["name", "amount", "status", "note"])
        t.session.subscribeCell(id, column, () => told.push(`${id}.${column}`));
    const publications = vi.fn();
    t.api.subscribe(publications);
    const structure = vi.fn();
    t.session.subscribe(structure);
    for (const text of ["R", "Re", "Ren"]) t.session.setText(a, "name", text);
    expect(told).toEqual([`${a}.name`, `${a}.name`, `${a}.name`]);
    t.session.setValue(a, "status", "open");
    expect(told.slice(3).sort()).toEqual([`${a}.note`, `${a}.status`]);
    t.source.setField(b, "amount", "5.00"); // the app writes into the store itself
    expect(told.at(-1)).toBe(`${b}.amount`);
    expect(t.session.getCell(b, "amount").text).toBe("5.00");
    expect([publications.mock.calls.length, structure.mock.calls.length]).toEqual([0, 0]);
  });

  it("T-CR-04 a field goes back to what it was, also to text that is no value", async () => {
    const t = await mountDrafts();
    const id = t.add({ amount: "12x" });
    const back = t.session.remember(id, "amount");
    expect(back()).toBe(false);
    t.session.setText(id, "amount", "13");
    expect(back()).toBe(true);
    expect(t.session.getCell(id, "amount")).toMatchObject({ text: "12x", isBroken: true });
  });
});

describe("create", () => {
  it("T-CR-08 the created rows are on top, the drafts are gone, and nothing is read again", async () => {
    const t = await mountDrafts();
    t.add({ name: "Rent", amount: "10" });
    t.add();
    t.add({ name: "Gas" });
    const outcome = t.session.create();
    const [create] = t.creates;
    expect(create!.request.drafts.map(({ row }) => row.title)).toEqual(["Rent", "Gas"]);
    await create!.answer(create!.store());
    expect(await outcome).toEqual({
      status: "created",
      createdIds: ["new1", "new2"],
      hiddenByQuery: 0,
    });
    await t.settle();
    expect(t.shown().slice(0, 3)).toEqual(["new1", "new2", "t0"]);
    expect(t.requests).toEqual([]);
    expect(t.session.getView().draftIds).toHaveLength(1); // the empty one
    expect(t.api.getSnapshot().highlights.get("new1")).toEqual(new Set(["bmesh-row-created"]));
    expect(t.said.slice(-2)).toEqual(["Creating 2 items", "2 items created"]);
    t.api.refresh();
    await t.settle();
    expect(t.shown()[0]).toBe("t0");
    expect(t.api.getSnapshot().highlights.size).toBe(0);
  });

  it("T-CR-08, E-94 in groups, or without the option, one refresh shows them", async () => {
    for (const isBare of [false, true]) {
      const t = await mountDrafts({ bare: isBare });
      if (!isBare) t.api.setGroupBy([{ field: "status" }]);
      await t.settle();
      t.requests.length = 0;
      t.add({ name: "Rent", amount: "1" });
      const outcome = t.session.create();
      await t.creates[0]!.answer(t.creates[0]!.store());
      await outcome;
      await t.settle();
      expect(t.requests).toHaveLength(1);
      expect(t.api.getSnapshot().totalCount).toBe(11);
    }
  });

  it("T-CR-17 a created item is selected and summed like any other row", async () => {
    const t = await mountDrafts();
    t.add({ name: "Rent", amount: "10" });
    void t.session.create();
    await t.creates[0]!.answer(t.creates[0]!.store());
    await t.settle();
    t.api.selectRows(["new1", "t1"]);
    await t.settle();
    expect(t.api.getSelectionCount()).toMatchObject({ value: 2, precision: "exact" });
    t.api.selectAllMatching();
    await t.settle();
    expect(t.api.isRowSelected("new1")).toBe(true);
  });

  it("T-CR-17 a saved view that is applied keeps the items, and the column they need", async () => {
    const t = await mountDrafts();
    const id = t.add({ name: "Rent" });
    const view = t.api.getViewState()!;
    const result = t.api.applyViewState({
      ...view,
      columns: { ...view.columns, hidden: ["name", "note"] },
      sort: [{ columnId: "amount", direction: "desc" }],
    });
    expect(result.ok).toBe(true);
    await t.settle();
    expect(t.session.getView().forcedColumns).toEqual(["name"]);
    expect(t.api.getViewState()!.columns.hidden).toEqual(["name", "note"]);
    expect(t.texts(id).name).toBe("Rent");
  });

  it("T-CR-09, E-90 only empty drafts, also with what the app put in: nothing is sent", async () => {
    const t = await mountDrafts();
    t.session.addDraft({ note: "from the app" });
    t.add();
    expect(await t.session.create()).toEqual({ status: "empty" });
    expect(t.creates).toEqual([]);
    expect(t.said.at(-1)).toBe("Enter at least one item to create");
  });

  it("T-CR-09 one invalid draft: nothing is sent, and the first error gets the focus", async () => {
    const t = await mountDrafts({
      drafts: { validate: (row) => (row.note === "bad" ? { note: "Not that note" } : {}) },
    });
    t.add({ name: "Good" });
    const b = t.add({ amount: "1.234" });
    const c = t.add({ name: "x".repeat(21), note: "bad", due: "yesterday" });
    expect(await t.session.create()).toEqual({
      status: "invalid",
      invalidCount: 2,
      firstInvalid: { rowId: b, columnId: "name" },
    });
    expect(t.creates).toEqual([]);
    expect(t.focused.at(-1)).toBe(`${b}.name`);
    expect(t.said.at(-1)).toBe("2 new items need fixing before they can be created");
    const error = (id: string, column: string) => t.session.getCell(id, column).error;
    expect(error(b, "name")).toBe("Enter a value");
    expect(error(b, "amount")).toBe("Enter a number with up to two decimal places");
    expect(error(c, "name")).toBe("Use 20 characters or fewer");
    expect(error(c, "note")).toBe("Not that note");
    expect(error(c, "due")).toBe("Enter a valid date");
    // From here on the errors follow what is typed.
    t.session.setText(c, "note", "fine");
    expect(error(c, "note")).toBeUndefined();
    t.session.setText(b, "amount", "1.2");
    expect(error(b, "amount")).toBeUndefined();
    expect(error(b, "name")).toBe("Enter a value");
  });

  it("T-CR-09 an error of a column that is not on display is told with the draft", async () => {
    const t = await mountDrafts();
    const id = t.add({ name: "Rent", due: "never" });
    t.api.setColumnVisibility("due", false);
    expect(await t.session.create()).toMatchObject({
      status: "invalid",
      firstInvalid: { rowId: id, columnId: "due" },
    });
    expect(t.session.getRow(id).message).toBe("Due: Enter a valid date");
  });

  it("T-CR-10, E-91 what the server refused stays, with its errors", async () => {
    const t = await mountDrafts();
    const a = t.add({ name: "Rent" });
    const b = t.add({ name: "Gas", amount: "5" });
    const c = t.add({ name: "Water" });
    const outcome = t.session.create();
    const [create] = t.creates;
    await create!.answer(create!.store({ [b]: "amount:Too much", [c]: "Is there already" }));
    expect(await outcome).toEqual({
      status: "partial",
      createdIds: ["new1"],
      failed: 2,
      hiddenByQuery: 0,
    });
    expect(t.session.getView().draftIds).toEqual([b, c]);
    expect(t.session.getCell(b, "amount")).toMatchObject({ text: "5", error: "Too much" });
    expect(t.session.getRow(c).message).toBe("Is there already");
    expect(t.said.at(-1)).toBe("1 item created. 2 items were not created");
    t.session.setText(b, "amount", "4");
    expect(t.session.getCell(b, "amount").error).toBeUndefined();
    expect(a).not.toBe(b);
  });

  it("T-CR-10 a refused field that is changed is right again, and no other one", async () => {
    const t = await mountDrafts();
    const id = t.add({ name: "One", amount: "5" });
    void t.session.create();
    const errors = [
      { draftId: id, field: "title", message: "Taken" },
      { draftId: id, field: "amount", message: "Too much" },
    ];
    await t.creates[0]!.answer({ created: [], errors });
    const words = (): unknown[] =>
      ["name", "amount"].map((column) => t.session.getCell(id, column).error);
    expect(words()).toEqual(["Taken", "Too much"]);
    t.session.setText(id, "due", "2026-04-03");
    expect(words()).toEqual(["Taken", "Too much"]);
    t.session.setValue(id, "amount", "4");
    expect(words()).toEqual(["Taken", undefined]);
    t.session.paste({ rowId: id, columnId: "name" }, "Other\t5");
    expect(words()).toEqual([undefined, undefined]);
  });

  it("T-CR-11, E-92 says how many the query hides", async () => {
    const t = await mountDrafts();
    t.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: "eq", value: "open" },
    } as never);
    await t.settle();
    t.add({ name: "Rent" });
    const shown = t.add({ name: "Gas" });
    t.session.setValue(shown, "status", "open");
    const outcome = t.session.create();
    await t.creates[0]!.answer(t.creates[0]!.store());
    expect(await outcome).toMatchObject({ status: "created", hiddenByQuery: 1 });
    expect(t.said.slice(-2)).toEqual(["2 items created", "1 is hidden by the search or filters"]);
  });

  it("T-CR-13, E-93 a second create is busy; the drafts of the first cannot be changed", async () => {
    const confirmDiscard = vi.fn(() => true);
    const t = await mountDrafts({ confirmDiscard });
    const a = t.add({ name: "Rent" });
    const outcome = t.session.create();
    expect(await t.session.create()).toEqual({ status: "busy" });
    expect(t.session.getCell(a, "name").isLocked).toBe(true);
    expect(t.session.setText(a, "name", "Other")).toBe(false);
    expect(t.session.removeDraft(a)).toBe(false);
    expect(await t.session.discard()).toBe(false);
    expect(confirmDiscard).not.toHaveBeenCalled();
    expect(t.session.paste({ rowId: a, columnId: "name" }, "x\ty").rows).toBe(0);
    const b = t.add({ name: "Typed meanwhile" });
    await t.creates[0]!.answer(t.creates[0]!.store());
    expect(await outcome).toMatchObject({ status: "created" });
    expect(t.session.getView().draftIds).toEqual([b]);
    expect(t.creates).toHaveLength(1);
  });

  it("T-CR-14, E-95 the drafts, their text and a create on its way outlive the session", async () => {
    const t = await mountDrafts();
    const a = t.add({ name: "Rent" });
    const b = t.add({ amount: "12x" });
    void t.session.create(); // b is invalid
    t.session.removeDraft(b);
    const c = t.add({ amount: "3x", name: "Later" });
    t.session.removeDraft(a);
    t.session.attach()();
    const next = t.makeSession();
    const off = next.attach();
    expect(next.getCell(c, "amount")).toMatchObject({ text: "3x", isBroken: true });
    next.setText(c, "amount", "3");
    void next.create();
    off();
    const third = t.makeSession();
    third.attach();
    expect(await third.create()).toEqual({ status: "busy" });
    await t.creates[0]!.answer(t.creates[0]!.store());
    await t.settle();
    expect(third.getView()).toMatchObject({ draftIds: [], isCreating: false });
    expect(t.shown()[0]).toBe("new1");
  });

  it("T-CR-14 an answer while the grid is not on screen shows when it is back", async () => {
    const t = await mountDrafts();
    t.add({ name: "Rent" });
    void t.session.create();
    t.session.attach()();
    await t.creates[0]!.answer(t.creates[0]!.store());
    expect(t.source.getRowIds()).toEqual([]);
    t.session.attach();
    await t.settle();
    expect(t.shown()[0]).toBe("new1");
    expect(t.said.at(-1)).toBe("1 item created");
  });

  it("T-CR-08 the rows of another adapter are not put into the list: it is read again", async () => {
    const t = await mountDrafts();
    t.add({ name: "Rent" });
    void t.session.create();
    t.api.setAdapter(t.makeAdapter());
    await t.settle();
    t.requests.length = 0;
    await t.creates[0]!.answer(t.creates[0]!.store());
    await t.settle();
    expect(t.api.getKeepOnTopIds!()).toEqual([]);
    expect(t.requests).toHaveLength(1);
    expect(t.source.getRowIds()).toEqual([]);
  });

  it("T-CR-10 fewer rows than drafts, or no answer worth the name: nothing leaves", async () => {
    for (const answer of [{ created: [], errors: [] }, undefined, { created: [undefined] }, 7]) {
      const t = await mountDrafts();
      const a = t.add({ name: "Rent" });
      const outcome = t.session.create();
      await t.creates[0]!.answer(answer as never);
      expect(await outcome).toMatchObject({ status: "error" });
      expect(t.source.getRowIds()).toEqual([a]);
      expect(t.session.getRow(a).message).toMatch(/^This item may have been created/);
      expect(t.session.getView().isCreating).toBe(false);
    }
  });

  it("T-CR-10 a refusal of all, a broken line, and a handler that throws", async () => {
    const t = await mountDrafts();
    const a = t.add({ name: "Rent" });
    let outcome = t.session.create();
    await t.creates[0]!.fail(refusal);
    expect(await outcome).toEqual({ status: "error", error: refusal });
    expect(t.session.getRow(a).message).toBe("Could not create: The period is closed.");
    outcome = t.session.create();
    expect(t.session.getRow(a)).toMatchObject({ message: undefined, isLocked: true });
    await t.creates[1]!.fail(lost);
    expect(await outcome).toMatchObject({ status: "error" });
    expect(t.session.getRow(a).message).toMatch(/may have been created: The line broke/);
    // The same item: a server that remembers the key does not create it twice.
    const keys = t.creates.map(({ request }) => request.drafts[0]!.key);
    expect(keys[0]).toBe(keys[1]);
  });
});

describe("a create without an answer", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  const giveUp = async (more = {}) => {
    const t = await mountDrafts(more);
    const a = t.add({ name: "Rent" });
    const outcome = t.session.create();
    vi.advanceTimersByTime(30_000);
    expect(await outcome).toMatchObject({ status: "error", error: { kind: "timeout" } });
    expect(t.session.getRow(a)).toMatchObject({ isLocked: false });
    expect(t.session.getRow(a).message).toMatch(/may have been created/);
    return { ...t, a };
  };

  it("T-CR-13 is given up after the time limit; the late answer still counts", async () => {
    const t = await giveUp();
    await t.creates[0]!.answer(t.creates[0]!.store());
    await t.settle();
    expect(t.source.getRowIds()).toEqual([]);
    expect(t.shown()[0]).toBe("new1");
    expect(t.events).toEqual([{ ids: ["new1"], draftIds: [t.a], isLate: true }]);
    expect(t.said.at(-1)).toBe("1 item created");
  });

  it("T-CR-13 a draft that was changed meanwhile stays, and says what happened", async () => {
    const t = await giveUp();
    t.session.setText(t.a, "name", "Rent and gas");
    await t.creates[0]!.answer(t.creates[0]!.store());
    await t.settle();
    expect(t.texts(t.a).name).toBe("Rent and gas");
    expect(t.session.getRow(t.a).message).toMatch(/was created, but without your last changes/);
    expect(t.shown()[0]).toBe("new1");
  });

  it("T-CR-13 sent again, then the first answer comes and the second is a refusal", async () => {
    const t = await giveUp();
    const second = t.session.create();
    await t.creates[0]!.answer(t.creates[0]!.store());
    expect(t.source.getRowIds()).toEqual([t.a]); // the second request has it
    await t.creates[1]!.fail(gridError("validation", "Is there already."));
    await second;
    await t.settle();
    expect(t.source.getRowIds()).toEqual([]);
    expect(t.shown().filter((id) => id?.startsWith("new"))).toEqual(["new1"]);
  });

  it("T-CR-13 two requests were given up, and both had created it: it is no draft any more", async () => {
    const t = await giveUp();
    t.session.setText(t.a, "name", "Rent and gas");
    void t.session.create();
    vi.advanceTimersByTime(30_000);
    await flush();
    const third = t.session.create();
    await t.creates[1]!.answer(t.creates[1]!.store()); // as it is now
    await t.creates[0]!.answer(t.creates[0]!.store()); // as it was first
    await t.creates[2]!.fail(refusal);
    await third;
    expect(t.source.getRowIds()).toEqual([]);
    expect(t.api.getKeepOnTopIds!()).toEqual(["new2", "new1"]);
  });

  it("T-CR-13 a late refusal says so; one about a draft that was changed says nothing", async () => {
    const t = await giveUp();
    await t.creates[0]!.answer({ created: [], errors: [{ draftId: t.a, message: "No." }] });
    expect(t.session.getRow(t.a).message).toBe("No.");
    const u = await giveUp();
    u.session.setText(u.a, "name", "Other");
    await u.creates[0]!.fail(refusal);
    expect(u.session.getRow(u.a).message).toMatch(/may have been created/);
  });

  it("T-CR-13 0 waits forever", async () => {
    const t = await mountDrafts({ createTimeout: 0 });
    t.add({ name: "Rent" });
    void t.session.create();
    vi.advanceTimersByTime(1e9);
    await flush();
    expect(t.session.getView().isCreating).toBe(true);
  });
});

describe("paste", () => {
  it("T-CR-05, E-84 501 rows: 500 are written, and it is told", async () => {
    const t = await mountDrafts();
    const id = t.add();
    const notified = vi.fn();
    t.source.subscribe(notified);
    const text = Array.from({ length: 501 }, (_, i) => `Item ${i}\t${i}`).join("\r\n");
    expect(t.session.paste({ rowId: id, columnId: "name" }, text)).toMatchObject({
      rows: 500,
      truncated: true,
    });
    expect(notified).toHaveBeenCalledTimes(1);
    expect(t.said.at(-1)).toBe("Only the first 500 rows were pasted");
    expect(t.session.getView().draftIds).toHaveLength(500);
    expect(t.api.getSnapshot().drafts?.count).toBe(500);
  });

  it("T-CR-07, E-88, E-89 values go to their fields; what is no value keeps its text", async () => {
    const t = await mountDrafts();
    const a = t.add({ name: "Old", note: "stays" });
    const b = t.add({ amount: "1x" });
    // From Name: amount, due, status, urgent.
    const result = t.session.paste(
      { rowId: a, columnId: "name" },
      "Rent\t(1,200.50)\t03/04/2027\tMATCHED\tyes\nGas\tmany\t31/02/2027\tgone\tNo\n",
    );
    expect(result).toMatchObject({ rows: 2, truncated: false, droppedCells: 0 });
    expect(result.errors.map(({ code }) => code)).toEqual([
      "invalid-number",
      "invalid-date",
      "unknown-option",
    ]);
    expect(t.source.getRow(a)).toEqual({
      ...emptyThing(),
      title: "Rent",
      amount: "-1200.50",
      due: "2027-04-03",
      status: "matched",
      urgent: true,
      note: "stays",
    });
    expect(t.source.getRow(b)).toMatchObject({ title: "Gas", amount: null, urgent: false });
    expect(t.texts(b)).toMatchObject({ amount: "many", due: "31/02/2027", status: "gone" });
    expect(t.session.getCell(b, "status")).toMatchObject({
      isBroken: true,
      error: '"gone" is not one of the available options',
    });
    expect(t.said.at(-1)).toBe("2 rows pasted. 3 cells need fixing");
    expect(await t.session.create()).toMatchObject({ status: "invalid", invalidCount: 1 });
    t.session.setText(b, "amount", "5");
    t.session.setText(b, "due", "");
    t.session.setValue(b, "status", null);
    void t.session.create();
    expect(t.creates).toHaveLength(1);
  });

  it("T-CR-07 a text that is too long is kept and told, not cut", async () => {
    const t = await mountDrafts();
    const id = t.add();
    const long = "n".repeat(300);
    t.session.paste({ rowId: id, columnId: "name" }, `${"x".repeat(25)}\t1`);
    t.session.paste({ rowId: id, columnId: "note" }, `${long}\n`);
    expect(t.texts(id)).toMatchObject({ name: "x".repeat(25), note: long });
    expect(t.session.getCell(id, "note").error).toBe("Use 200 characters or fewer");
    expect(await t.session.create()).toMatchObject({ status: "invalid" });
  });

  it("T-CR-07 says which cells and columns were left out", async () => {
    const t = await mountDrafts();
    const id = t.add();
    t.api.setColumnOrder(["name", "id", "amount", "note", "due", "status", "urgent", "side"]);
    const result = t.session.paste({ rowId: id, columnId: "name" }, "a\t1\tn\t\t\t\textra\n");
    expect(result).toMatchObject({ rows: 1, skippedColumns: ["id"], droppedCells: 1 });
    expect(t.source.getRow(id)).toMatchObject({ title: "a", amount: "1", note: "n" });
    expect(t.said.at(-1)).toBe(
      "1 row pasted. 1 cell did not fit and was left out. Cannot be filled in, so left out: Reference",
    );
  });

  it("T-CR-06, E-86 by the locale; the copy of a grid has a point in every locale", async () => {
    const t = await mountDrafts({ locale: "de-DE" });
    const id = t.add();
    const at = { rowId: id, columnId: "amount" };
    t.session.paste(at, "1.234,50\n");
    expect(t.source.getRow(id).amount).toBe("1234.50");
    t.session.paste(at, "1.234", { copied: true });
    expect(t.source.getRow(id).amount).toBe("1.234");
    t.session.paste(at, "1.234\n");
    expect(t.source.getRow(id).amount).toBe("1234");
  });

  it("T-CR-05 over the limit of the store, and in the middle of a create", async () => {
    const source = createDraftStore<Thing>({ empty: emptyThing, maxDrafts: 3 });
    const t = await mountDrafts({ source });
    t.add({ name: "Rent" });
    const gap = t.add();
    t.add({ name: "Gas" });
    void t.session.create();
    // The empty draft between two that are on their way.
    expect(t.session.paste({ rowId: gap, columnId: "name" }, "a\nb")).toMatchObject({ rows: 0 });
    expect(t.source.getRow(source.getRowIds()[2]!).title).toBe("Gas");
    expect(t.session.paste({ rowId: gap, columnId: "name" }, "a\t2")).toMatchObject({ rows: 1 });
    await t.creates[0]!.answer(t.creates[0]!.store());
    expect(t.session.paste({ rowId: gap, columnId: "name" }, "a\nb\nc\nd")).toMatchObject({
      rows: 3,
      truncated: true,
    });
  });

  it("T-CR-12, E-85 a header row is data", async () => {
    const t = await mountDrafts();
    const id = t.add();
    t.session.paste({ rowId: id, columnId: "name" }, "Name\tAmount\nRent\t1");
    expect(t.texts(id)).toMatchObject({ name: "Name", amount: "Amount" });
  });
});
