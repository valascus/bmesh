/** Who is told of a draft and its fields, and who is not told any more. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountDrafts } from "./draft.harness";
import { internalOf } from "../internal-api";

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());

it("T-CR-01 one function that listens twice is told until both have ended", async () => {
  const t = await mountDrafts();
  const id = t.add();
  const [cell, row, view] = [vi.fn(), vi.fn(), vi.fn()];
  const first = [
    t.session.subscribeCell(id, "name", cell),
    t.session.subscribeRow(id, row),
    t.session.subscribe(view),
  ];
  const second = [
    t.session.subscribeCell(id, "name", cell),
    t.session.subscribeRow(id, row),
    t.session.subscribe(view),
  ];
  for (const off of first) off();
  t.session.setText(id, "name", "Rent");
  expect([cell, row].map(({ mock }) => mock.calls.length)).toEqual([1, 0]);
  t.source.insert(0, t.source.getRow("none"));
  expect([cell, row, view].map(({ mock }) => mock.calls.length)).toEqual([1, 1, 1]);
  for (const off of second) off();
  t.session.setText(id, "name", "Rates");
  t.session.removeDraft(id);
  expect([cell, row, view].map(({ mock }) => mock.calls.length)).toEqual([1, 1, 1]);
});

it("T-CR-01 an end that is called again does not end the listeners that came after it", async () => {
  const t = await mountDrafts();
  const id = t.add();
  const cell = vi.fn();
  const row = vi.fn();
  const ended = [t.session.subscribeCell(id, "name", vi.fn()), t.session.subscribeRow(id, vi.fn())];
  for (const off of ended) off();
  t.session.subscribeCell(id, "name", cell);
  t.session.subscribeRow(id, row);
  for (const off of ended) off();
  t.source.setField(id, "title", "By the app");
  t.source.insert(0, t.source.getRow("none"));
  expect([cell, row].map(({ mock }) => mock.calls.length)).toEqual([1, 1]);
});

it("T-CR-01 the store is listened to for a draft as long as somebody asks for it, and once", async () => {
  const t = await mountDrafts();
  const id = t.add();
  let open = 0;
  const { subscribeRow } = t.source;
  const spy = vi.spyOn(t.source, "subscribeRow").mockImplementation((draftId, listener) => {
    open += 1;
    const off = subscribeRow(draftId, listener);
    return () => {
      open -= 1;
      off();
    };
  });
  const offs = [
    t.session.subscribeCell(id, "name", vi.fn()),
    t.session.subscribeCell(id, "due", vi.fn()),
    t.session.subscribeRow(id, vi.fn()),
  ];
  expect(open).toBe(1);
  offs[0]!();
  offs[2]!();
  expect(open).toBe(1);
  offs[1]!();
  offs[1]!();
  expect([open, spy.mock.calls.length]).toEqual([0, 1]);
});

it("T-CR-01 what the app writes, also away from the grid, is checked again and told once", async () => {
  const t = await mountDrafts();
  const id = t.add({ amount: "5" });
  await t.session.create();
  const cell = vi.fn();
  t.session.subscribeCell(id, "name", cell);
  expect(t.session.getCell(id, "name").error).toBe("Enter a value");
  t.source.setField(id, "title", "By the app");
  expect(t.session.getCell(id, "name")).toMatchObject({ text: "By the app", error: undefined });
  expect(t.session.getCell(id, "name")).toBe(t.session.getCell(id, "name"));
  expect(t.session.getRow(id)).toBe(t.session.getRow(id));
  expect(cell).toHaveBeenCalledTimes(1);
  t.source.remove(id); // by the app as well
  expect(t.session.getCell(id, "name")).toMatchObject({ text: "", error: undefined });
});

it("T-CR-01 a sort, a scroll and other rows tell the drafts nothing; a column that goes does", async () => {
  const t = await mountDrafts();
  const id = t.add();
  const [view, cell] = [vi.fn(), vi.fn()];
  t.session.getView();
  t.session.subscribe(view);
  t.session.subscribeCell(id, "name", cell);
  t.api.setSort([{ field: "title", direction: "desc" }]);
  await t.settle();
  t.api.setViewport({ scrollTop: 40 });
  await t.settle();
  expect([view.mock.calls.length, cell.mock.calls.length]).toEqual([0, 0]);
  t.api.setColumnVisibility("note", false);
  expect(view).toHaveBeenCalled();
  expect(t.session.getView().columns.map(({ id: column }) => column)).not.toContain("note");
  view.mockClear();
  t.api.setLocale("de-DE");
  expect(view).toHaveBeenCalled();
});

it("T-CR-01 a sort tells nothing either when nobody has read the view yet", async () => {
  const t = await mountDrafts();
  const view = vi.fn();
  t.session.subscribe(view);
  t.api.setSort([{ field: "title", direction: "desc" }]);
  await t.settle();
  expect(view).toHaveBeenCalledTimes(0);
  t.api.setColumnVisibility("note", false);
  expect(view).toHaveBeenCalled();
});

it("PF-PASTE one paste is told once: to the view, to each draft that is there, and by the grid", async () => {
  const t = await mountDrafts({ rows: 100 });
  t.api.setViewport({ containerHeight: 800, containerWidth: 900 });
  await t.settle();
  const ids = [t.add({ name: "Rent", amount: "x" }), t.add({ name: "Gas" })];
  await t.session.create(); // from now on their errors follow what is typed
  const seen: string[] = [];
  for (const id of ids) {
    t.session.subscribeCell(id, "name", () => seen.push(t.session.getCell(id, "name").text));
    t.session.subscribeCell(id, "amount", () => {
      const { text, error } = t.session.getCell(id, "amount");
      seen.push(`${text} ${error}`);
    });
  }
  const [view, grid] = [vi.fn(), vi.fn()];
  t.session.subscribe(view);
  t.api.subscribe(grid);
  t.session.paste({ rowId: ids[0]!, columnId: "name" }, "A\t1\nB\tmany\nC\t3\nD\t4");
  // Each once, and with all that is new: no value without its error.
  expect(seen).toEqual(["A", "1 undefined", "B", expect.stringMatching(/^many .*number/)]);
  expect(view).toHaveBeenCalledTimes(1);
  expect(grid).toHaveBeenCalledTimes(1);
  await t.settle();
  expect(grid).toHaveBeenCalledTimes(1);
  expect(t.requests).toEqual([]);
});

it("PF-PASTE the rows of a shorter list come with the drafts that took its room", async () => {
  const t = await mountDrafts({ rows: 100, attach: false });
  t.api.setViewport({ containerHeight: 800, containerWidth: 900 });
  await t.settle();
  const before = t.api.getSnapshot().rows.length;
  t.api.setViewport({ containerHeight: 200, containerWidth: 900 });
  const drafts = { count: 20, forcedVisibleColumns: [] };
  internalOf(t.api)._setDrafts(drafts);
  expect(t.api.getSnapshot().rows).toHaveLength(before); // they are not about the rows (INV-18)
  internalOf(t.api)._setDrafts(drafts); // the band has taken its room
  const { rows } = t.api.getSnapshot();
  expect(rows.length).toBeLessThan(before);
  const later = vi.fn();
  t.api.subscribe(later);
  await t.settle();
  expect(later).not.toHaveBeenCalled(); // the frame has nothing to add
  expect(t.api.getSnapshot().rows).toBe(rows);
  expect(t.requests).toEqual([]);
});

it("T-CR-01 a session that is not attached tells of what it writes, and of what a listener writes", async () => {
  const t = await mountDrafts({ attach: false });
  const [a, b] = [t.add(), t.add()];
  const [first, second] = [vi.fn(), vi.fn()];
  t.session.subscribeCell(a, "name", first);
  t.session.subscribeCell(b, "name", second);
  const off = t.source.subscribeRow(a, () => {
    off();
    t.source.setField(b, "title", "By the app");
  });
  t.session.setText(a, "name", "Rent");
  expect([first, second].map(({ mock }) => mock.calls.length)).toEqual([1, 1]);
});

it.each(["added", "pasted", "removed"])(
  "INV-24 an item is %s while the rows of a far scroll load: the list does not become an empty one",
  async (act) => {
    const t = await mountDrafts({ rows: 5_000 });
    t.api.setViewport({ containerHeight: 800, containerWidth: 900 });
    const [first] = [t.add({ name: "Rent" }), t.add({ name: "Gas" })];
    await t.settle();
    t.api.setViewport({ scrollTop: 100_000 });
    if (act === "added") t.add();
    else if (act === "removed") t.session.removeDraft(first!);
    else t.session.paste({ rowId: first!, columnId: "name" }, "A\t1\nB\t2\nC\t3");
    // The state is `success`: without a row the renderer says that there are none.
    const { queryState, rows, totalCount } = t.api.getSnapshot();
    expect([queryState.kind, totalCount]).toEqual(["success", 5_000]);
    expect(rows.length).toBeGreaterThan(0);
    await t.settle();
    expect(t.api.getSnapshot().rows.length).toBeGreaterThan(0);
  },
);
