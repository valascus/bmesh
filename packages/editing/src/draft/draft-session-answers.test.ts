/** Creating items (§8.12): several grids on one store, and answers that are odd, late or slow. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gridError } from "@bmesh/core";
import { createDraftStore } from "../draft-store";
import { flush } from "../cell/cell.harness";
import { emptyThing, mountDrafts, thingColumns, type Thing } from "./draft.harness";

const newOnes = (t: Awaited<ReturnType<typeof mountDrafts>>): string[] => [
  ...(t.api.getKeepOnTopIds?.() ?? []),
];

describe("two grids on one store", () => {
  it("T-CR-21 the one that is left still shows what it creates", async () => {
    const source = createDraftStore<Thing>({ empty: emptyThing });
    const a = await mountDrafts({ source });
    const b = await mountDrafts({ source });
    b.session.destroy(); // the second one leaves; the first is still on screen
    a.add({ name: "One" });
    const outcome = a.session.create();
    await a.creates[0]!.answer(a.creates[0]!.store());
    await outcome;
    await a.settle();
    expect(source.getRowIds()).toEqual([]);
    expect(newOnes(a)).toEqual(["new1"]);
    expect(a.said.at(-1)).toMatch(/created/i);
    expect(a.events).toHaveLength(1);
  });

  it("T-CR-21 the grid that creates is the one that shows the rows", async () => {
    const source = createDraftStore<Thing>({ empty: emptyThing });
    const a = await mountDrafts({ source });
    const b = await mountDrafts({ source });
    a.add({ name: "One" });
    void a.session.create();
    await a.creates[0]!.answer(a.creates[0]!.store());
    await a.settle();
    await b.settle();
    expect(newOnes(a)).toEqual(["new1"]);
  });
});

describe("two grids on one store, in the usual order", () => {
  it("T-CR-21 the old grid leaves after the new one came: the new one shows the rows", async () => {
    const source = createDraftStore<Thing>({ empty: emptyThing });
    const a = await mountDrafts({ source });
    const b = await mountDrafts({ source });
    a.session.destroy();
    b.add({ name: "One" });
    void b.session.create();
    await b.creates[0]!.answer(b.creates[0]!.store());
    await b.settle();
    expect(newOnes(b)).toEqual(["new1"]);
  });

  it("T-CR-21 a session that is destroyed does not abort the create of the other grid", async () => {
    const source = createDraftStore<Thing>({ empty: emptyThing });
    const a = await mountDrafts({ source });
    const b = await mountDrafts({ source });
    a.add({ name: "One" });
    void a.session.create();
    b.session.destroy();
    expect(a.creates[0]!.request.signal.aborted).toBe(false);
    a.session.destroy();
    expect(a.creates[0]!.request.signal.aborted).toBe(true);
  });
});

describe("a grid that comes back", () => {
  it("T-CR-21 it shows what it created, also when another grid has said so meanwhile", async () => {
    const source = createDraftStore<Thing>({ empty: emptyThing });
    const a = await mountDrafts({ source });
    const b = await mountDrafts({ source });
    a.add({ name: "One" });
    void a.session.create();
    a.session.attach()(); // its band is gone for a moment
    await a.creates[0]!.answer(a.creates[0]!.store());
    expect(b.said).toContain("1 item created");
    expect(newOnes(b)).toEqual([]); // the rows of another grid: it asks its server
    await b.settle();
    expect(b.requests).toHaveLength(1);
    a.session.attach();
    await a.settle();
    expect(newOnes(a)).toEqual(["new1"]);
    expect(a.said).not.toContain("1 item created");
  });

  it("T-CR-21 a new session of the same grid shows them once, and never again", async () => {
    const t = await mountDrafts();
    t.add({ name: "One" });
    void t.session.create();
    t.session.attach()();
    const next = t.makeSession();
    const off = next.attach();
    await t.creates[0]!.answer(t.creates[0]!.store());
    await t.settle();
    expect(newOnes(t)).toEqual(["new1"]);
    t.api.setSort([{ field: "title", direction: "asc" }]); // the user lets them go
    await t.settle();
    t.requests.length = 0;
    off();
    t.makeSession().attach();
    await t.settle();
    expect(newOnes(t)).toEqual([]);
    expect(t.requests).toEqual([]);
  });

  it("T-CR-21 nothing is said by a session that is not on screen", async () => {
    const t = await mountDrafts();
    t.add({ name: "One" });
    void t.session.create();
    t.session.attach()();
    await t.creates[0]!.answer(t.creates[0]!.store());
    expect([t.said.at(-1), t.events]).toEqual(["Creating 1 item", []]);
  });
});

describe("answers", () => {
  it("T-CR-22 says that the items were created without waiting for how many the filter hides", async () => {
    const t = await mountDrafts({
      connect: (adapter) => ({ ...adapter, matches: () => new Promise(() => {}) }),
    });
    const value = "open";
    t.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: "eq", value },
    } as never);
    await t.settle();
    t.add({ name: "One" });
    void t.session.create();
    await t.creates[0]!.answer(t.creates[0]!.store());
    await t.settle();
    expect(t.source.getRowIds()).toEqual([]); // the draft is gone already
    expect(t.said.at(-1)).toMatch(/created/);
  });

  it("T-CR-22 one row twice stands for one item: no draft may leave", async () => {
    const t = await mountDrafts();
    const [one, two] = [t.add({ name: "One" }), t.add({ name: "Two" })];
    const outcome = t.session.create();
    const { created } = t.creates[0]!.store({ [two]: "x" });
    await t.creates[0]!.answer({ created: [created[0]!, created[0]!], errors: [] });
    await outcome;
    expect(t.source.getRowIds()).toEqual([one, two]);
  });

  it("T-CR-22 null, foreign ids, a row without an id: nothing leaves", async () => {
    const answers = [null, { created: null }, { created: [null], errors: [] }, { errors: 5 }];
    for (const answer of answers) {
      const t = await mountDrafts();
      const id = t.add({ name: "One" });
      const outcome = t.session.create();
      await t.creates[0]!.answer(answer as never);
      expect((await outcome).status, JSON.stringify(answer)).not.toBe("created");
      expect(t.source.getRowIds()).toEqual([id]);
      expect(t.session.getCell(id, "name").isLocked).toBe(false);
    }
  });

  it("T-CR-22 a second request refuses what the first had created: no failed item is reported", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const t = await mountDrafts({ createTimeout: 1000 });
      t.add({ name: "One" });
      const first = t.session.create();
      vi.advanceTimersByTime(1001);
      expect((await first).status).toBe("error");
      const second = t.session.create();
      await t.creates[0]!.answer(t.creates[0]!.store());
      const [draft] = t.creates[1]!.request.drafts;
      await t.creates[1]!.answer({
        created: [],
        errors: [{ draftId: draft!.id, message: "It exists already" }],
      });
      const outcome = await second;
      expect(t.source.getRowIds()).toEqual([]);
      // The item is there and no draft is left: an app must not say that one failed.
      expect(outcome).toMatchObject({ status: "created", createdIds: ["new1"] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-CR-22 the same when the second request fails altogether", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const t = await mountDrafts({ createTimeout: 1000 });
      t.add({ name: "One" });
      void t.session.create();
      vi.advanceTimersByTime(1001);
      await flush();
      const before = t.said.length;
      const second = t.session.create();
      await t.creates[0]!.answer(t.creates[0]!.store());
      await t.creates[1]!.fail(gridError("validation", "It exists already"));
      expect(await second).toMatchObject({ status: "created", createdIds: ["new1"] });
      expect(t.source.getRowIds()).toEqual([]);
      expect(t.said.slice(before)).toEqual(["Creating 1 item", "1 item created"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-CR-22 an answer after ten minutes: its rows may be old, so the list is read again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const t = await mountDrafts({ createTimeout: 0 });
      t.add({ name: "One" });
      void t.session.create();
      vi.advanceTimersByTime(11 * 60_000);
      await t.creates[0]!.answer(t.creates[0]!.store());
      await t.settle();
      expect(newOnes(t)).toEqual([]);
      expect(t.requests).toHaveLength(1);
      expect(t.source.getRowIds()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-CR-22 the draft is removed during the wait, and the late answer still shows the item", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const t = await mountDrafts({ createTimeout: 1000 });
      const id = t.add({ name: "One" });
      const first = t.session.create();
      vi.advanceTimersByTime(1001);
      await first;
      const copy = t.session.duplicateDraft(id);
      t.session.removeDraft(id);
      await t.creates[0]!.answer(t.creates[0]!.store());
      expect(newOnes(t)).toEqual(["new1"]);
      expect(t.source.getRowIds()).toEqual([copy.ok ? copy.value : ""]);
      expect(t.events).toEqual([{ ids: ["new1"], draftIds: [], isLate: true }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("another grid", () => {
  it("T-CR-21 shows what was created after it had read its rows, once its band is there", async () => {
    const source = createDraftStore<Thing>({ empty: emptyThing });
    const a = await mountDrafts({ source });
    a.add({ name: "One" });
    void a.session.create();
    const b = await mountDrafts({ source, attach: false });
    a.session.destroy();
    a.api.destroy();
    await a.creates[0]!.answer(a.creates[0]!.store());
    b.server.rows = [...a.server.rows]; // one server
    b.requests.length = 0;
    b.session.attach();
    await b.settle();
    expect(b.said).toContain("1 item created");
    expect(b.shown()).toContain("new1");
  });

  it("T-CR-21 setAdapter with other columns in the middle: read again, nothing put on top", async () => {
    const t = await mountDrafts();
    t.add({ name: "One" });
    const outcome = t.session.create();
    const columns = thingColumns.filter(({ id }) => id !== "amount");
    t.api.setAdapter({ ...t.makeAdapter(), columns });
    await t.settle();
    t.requests.length = 0;
    await t.creates[0]!.answer(t.creates[0]!.store());
    await outcome;
    await t.settle();
    expect(newOnes(t)).toEqual([]);
    expect(t.requests.length).toBeGreaterThan(0);
    expect(t.source.getRowIds()).toEqual([]);
  });

  it("T-CR-21 stopped in the middle of a create in groups, it is read again when it starts", async () => {
    const t = await mountDrafts();
    t.api.setGroupBy([{ field: "status" }]);
    await t.settle();
    t.add({ name: "One" });
    const outcome = t.session.create();
    t.api.stop();
    await t.creates[0]!.answer(t.creates[0]!.store());
    await outcome;
    t.requests.length = 0;
    t.api.start();
    await t.settle();
    await flush();
    await t.settle();
    expect(t.requests.length).toBeGreaterThan(0);
    expect(t.source.getRowIds()).toEqual([]);
  });
});

describe("columns", () => {
  it("T-CR-03 the last columns cannot be hidden because a new item forces one", async () => {
    const t = await mountDrafts();
    expect(t.api.setColumnVisibility("name", false).ok).toBe(true);
    const id = t.add();
    for (const { id: column } of thingColumns) t.api.setColumnVisibility(column, false);
    t.session.removeDraft(id);
    const { visibleStart, visibleMain, visibleEnd } = t.api.getSnapshot().columnLayout;
    expect(visibleStart.length + visibleMain.length + visibleEnd.length).toBeGreaterThan(0);
  });
});

describe("a late answer with fewer rows than items", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());
  const unsure = /may have been created/;
  const late = async (
    between: (t: Awaited<ReturnType<typeof mountDrafts>>, id: string) => void,
  ) => {
    const t = await mountDrafts();
    const [id, other] = [t.add({ name: "One" }), t.add({ name: "Two" })];
    void t.session.create();
    vi.advanceTimersByTime(30_000);
    await flush();
    expect(t.session.getRow(id).message).toMatch(unsure);
    between(t, id);
    const before = t.session.getRow(id).message;
    await t.creates[0]!.answer({ created: [], errors: [] });
    return { t, other, before, after: t.session.getRow(id).message };
  };

  it("T-CR-22 says so of an item that nobody touched", async () => {
    const { t, before, after, other } = await late(() => {});
    expect(after).not.toBe(before);
    expect(t.session.getRow(other).message).toBe(after);
    expect(t.session.getView().draftIds).toHaveLength(2);
  });

  it("T-CR-22 says nothing of one that was changed, sent again or removed since", async () => {
    const changed = await late((t, id) => void t.session.setText(id, "name", "Other"));
    expect(changed.after).toBe(changed.before);
    const sent = await late((t) => void t.session.create());
    expect([sent.before, sent.after]).toEqual([undefined, undefined]);
    const removed = await late((t, id) => void t.session.removeDraft(id));
    expect(removed.after).toBeUndefined();
    expect(removed.t.session.getRow(removed.other).message).toBeDefined();
  });

  it("T-CR-13 a removal by the app in the middle of a create: its failure is of the other one", async () => {
    const t = await mountDrafts();
    const [id, other] = [t.add({ name: "One" }), t.add({ name: "Two" })];
    const outcome = t.session.create();
    t.source.remove(id);
    await t.creates[0]!.fail(gridError("network", "Down."));
    expect((await outcome).status).toBe("error");
    expect(t.session.getRow(id).message).toBeUndefined();
    expect(t.session.getRow(other).message).toBeDefined();
  });

  it("T-CR-13 a draft that a listener of the app removes during the check is not sent", async () => {
    const t = await mountDrafts();
    const [id, other] = [t.add({ name: "One" }), t.add({ name: "Two" })];
    const off = t.source.subscribe(() => {
      off();
      t.source.remove(id);
    });
    void t.session.create();
    await flush();
    expect(t.source.getRowIds()).toEqual([other]);
    expect(t.creates.map(({ request }) => request.drafts.map(({ row }) => row.title))).toEqual([
      ["Two"],
    ]);
  });

  it("T-CR-13 nor is it an error, when it was wrong; without another one there is nothing to create", async () => {
    const removeAtCheck = async (values: readonly Record<string, string>[], at: number) => {
      const t = await mountDrafts();
      const ids = values.map((each) => t.add(each));
      const off = t.source.subscribeRow(ids[at]!, () => {
        off();
        t.source.remove(ids[at]!);
      });
      const outcome = t.session.create();
      await flush();
      return { t, ids, outcome };
    };
    // The one without a name goes; the other one is fine.
    const wrong = await removeAtCheck([{ amount: "5" }, { name: "Two" }], 0);
    expect(wrong.t.creates.map(({ request }) => request.drafts.map(({ id }) => id))).toEqual([
      [wrong.ids[1]],
    ]);
    const only = await removeAtCheck([{ name: "One" }], 0);
    expect(await only.outcome).toEqual({ status: "empty" });
    expect(only.t.creates).toEqual([]);
    expect(only.t.session.getView().isCreating).toBe(false);
  });
});

describe("paste", () => {
  const dependencies = { title: (): Partial<Thing> => ({ status: "open" }) };

  it("T-CR-23 an error does not stay on a field that a dependency has filled in since", async () => {
    const t = await mountDrafts({ drafts: { dependencies } });
    const id = t.add();
    t.session.paste({ rowId: id, columnId: "status" }, "nonsense\t");
    expect(t.session.getCell(id, "status").error).toBeDefined();
    t.session.setText(id, "name", "One"); // the status follows from it
    expect(t.session.getCell(id, "status")).toMatchObject({ value: "open", isBroken: false });
    expect(t.session.getCell(id, "status").error).toBeUndefined();
  });

  it("T-CR-23 nor when the same paste makes the dependency fill it in", async () => {
    const t = await mountDrafts({ drafts: { dependencies } });
    const id = t.add();
    t.session.paste({ rowId: id, columnId: "name" }, "One\tmany\t\tnonsense");
    expect(t.session.getCell(id, "status")).toMatchObject({ value: "open", error: undefined });
    expect(t.session.getCell(id, "amount").error).toBe('"many" is not a valid number');
  });

  it("T-CR-23 quotes, tabs in a copy, formulas and locales", async () => {
    const t = await mountDrafts({ locale: "de-DE" });
    const id = t.add();
    const own = '"a\tb"\t1234.5\t\topen\n\'=1+1\t2\t\tmatched\n';
    const done = t.session.paste({ rowId: id, columnId: "name" }, own, { copied: true });
    expect(done).toMatchObject({ rows: 2, truncated: false, errors: [] });
    const [a, b] = t.source.list();
    expect(a!.row).toMatchObject({ title: "a\tb", amount: "1234.5", status: "open" });
    expect(b!.row).toMatchObject({ title: "=1+1", amount: "2", status: "matched" });
    const other = t.add();
    t.session.paste({ rowId: other, columnId: "name" }, "x\t1.234,50\t03/04/2026\tOPEN");
    expect(t.source.getRow(other)).toMatchObject({ amount: "1234.50", due: "2026-04-03" });
  });

  it("T-CR-23 a refusal of all by kind keeps every text", async () => {
    const t = await mountDrafts();
    const id = t.add({ name: "One", amount: "5" });
    const outcome = t.session.create();
    await t.creates[0]!.fail(gridError("forbidden", "No"));
    expect((await outcome).status).toBe("error");
    expect(t.texts(id)).toMatchObject({ name: "One", amount: "5" });
  });
});
