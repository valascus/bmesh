/** Review of the deferred live mode: every test here states what should happen. */
import { describe, expect, it } from "vitest";
import { open, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { deferredLive } from "./deferred-live";
import type { LiveOptions } from "./live-model";
import type { LivePatch } from "./patch";

const rowsOf = (count: number): Partial<Item>[] => Array.from({ length: count }, () => ({}));
type Opened = Awaited<ReturnType<typeof open>>;
const PAGED = { maxPage: 20 };
const openLive = (
  count = 100,
  live: Partial<LiveOptions> = {},
  config: Parameters<typeof open>[1] = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => open(rowsOf(count), config, { live: deferredLive(live), ...options });
const live = (g: Opened) => g.grid.getSnapshot().live!;
const value = (g: Opened, id: string) => g.grid.getCellValue(id, "v");
const painted = (g: Opened): string[] => {
  const { rows, rowsStartIndex, viewport } = g.grid.getSnapshot();
  const first = Math.floor(viewport.scrollTop / ROW);
  return rows
    .map((r, i) => ({
      at: rowsStartIndex + i,
      text: `${r.kind === "placeholder" ? `(${r.state})` : r.rowId}=${String(value(g, r.rowId))}`,
    }))
    .filter(({ at }) => at >= first && at < first + VISIBLE)
    .map(({ at, text }) => `${at}:${text}`);
};
const ids = (g: Opened): string[] => painted(g).map((p) => p.split(":")[1]!.split("=")[0]!);
const inOrder = (g: Opened): Item[] => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const set = (g: Opened, id: string, v: number): LivePatch<Item> => {
  const i = g.server.rows.findIndex((r) => r.id === id);
  const previousValue = g.server.rows[i]!.v;
  g.server.rows[i] = { ...g.server.rows[i]!, v };
  return { kind: "cell-update", rowId: id, field: "v", value: v, previousValue };
};
const insert = (g: Opened, id: string, pos: number): LivePatch<Item> => {
  const row: Item = { id, region: "R0", account: "A0", desk: null, n: 0, v: 0, pos };
  g.server.rows.push(row);
  return { kind: "row-insert", rowId: id, row, index: inOrder(g).indexOf(row) };
};
const remove = (g: Opened, id: string): LivePatch<Item> => {
  const sorted = inOrder(g);
  const index = sorted.findIndex((r) => r.id === id);
  const row = sorted[index]!;
  g.server.rows = g.server.rows.filter((r) => r !== row);
  return { kind: "row-delete", rowId: id, row, index };
};
const selected = (g: Opened): string[] => {
  const { selection } = g.grid.getSnapshot();
  return selection.kind === "explicit" ? [...selection.rowIds] : [];
};
/** Everything the user reads while scrolling down from `from` to `to`. */
const readThrough = async (g: Opened, from: number, to: number): Promise<string[]> => {
  const byPlace = new Map<number, string>();
  for (let top = from; top <= to; top += 8) {
    await g.scroll(top);
    for (const p of painted(g)) {
      const [at, text] = p.split(":") as [string, string];
      byPlace.set(Number(at), text.split("=")[0]!);
    }
  }
  return [...byPlace].sort(([a], [b]) => a - b).map(([, id]) => id);
};

describe("review: scrolling while changes wait", () => {
  it("S1 no row is skipped after a page that contains a waiting insert", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([insert(g, "new", 204.5)]);
    const read = await readThrough(g, 180, 260);
    const missing = Array.from({ length: 80 }, (_, i) => `r${180 + i}`).filter(
      (id) => !read.includes(id),
    );
    expect(missing).toEqual([]);
    g.grid.destroy();
  });
  it("S1b the same with the default pages of 500 rows", async () => {
    const g = await openLive(3_000, {}, { blockSize: 100 });
    g.server.emit([insert(g, "new", 1_204.5)]);
    const read = new Set<string>();
    for (let top = 1_000; top < 1_700; top += 10) {
      g.grid.setViewport({ scrollTop: top * ROW });
      await g.clock.run(200);
      for (const id of ids(g)) read.add(id);
    }
    const all = Array.from({ length: 700 }, (_, i) => `r${1_000 + i}`);
    expect(all.filter((id) => !read.has(id))).toEqual([]);
    g.grid.destroy();
  });
  it("S2 a page that lacks a row whose delete waits leaves no loading slot after it", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([remove(g, "r205")]);
    await g.scroll(200);
    await g.scroll(214);
    expect(ids(g).filter((id) => id.startsWith("("))).toEqual([]);
    g.grid.destroy();
  });
  it("S3 the end of the list with a waiting delete near it shows no endless loading row", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([remove(g, "r395")]);
    await g.scroll(388);
    expect(ids(g).filter((id) => id.startsWith("("))).toEqual([]);
    g.grid.destroy();
  });
  it("S4 after maxPending is passed the list continues where it was", async () => {
    const g = await openLive(400, { maxPending: 20 }, PAGED);
    g.server.emit(Array.from({ length: 30 }, (_, i) => insert(g, `x${i}`, -1 - i)));
    await g.clock.run(100);
    expect(live(g).reason).toBe("invalidate");
    const read = await readThrough(g, 0, 120);
    expect(read).toEqual(Array.from({ length: read.length }, (_, i) => `r${i}`));
    g.grid.destroy();
  });
  it("S4b the same with deletes: no row is skipped without a trace", async () => {
    const g = await openLive(400, { maxPending: 5 }, PAGED);
    g.server.emit(Array.from({ length: 10 }, (_, i) => remove(g, `r${i}`)));
    await g.clock.run(100);
    const read = await readThrough(g, 0, 120);
    const missing = Array.from({ length: 120 }, (_, i) => `r${i}`).filter(
      (id) => !read.includes(id),
    );
    expect(missing).toEqual([]);
    g.grid.destroy();
  });
  it("S5 a cursor view: insert inside a page to come", async () => {
    const g = await openLive(150, {}, { ...PAGED, pagination: "cursor" });
    g.server.emit([insert(g, "new", 64.5), remove(g, "r70")]);
    const read = await readThrough(g, 0, 120);
    const missing = Array.from({ length: 120 }, (_, i) => `r${i}`).filter(
      (id) => id !== "r70" && !read.includes(id),
    );
    expect(missing).toEqual([]);
    g.grid.destroy();
  });
  it("S6 the count stays while an invalidate waits", async () => {
    const g = await openLive(400, {}, PAGED);
    for (const o of g.server.observers) o.onInvalidate?.("x");
    for (let i = 0; i < 30; i += 1) insert(g, `x${i}`, 1000 + i);
    await g.scroll(100);
    expect(g.grid.getSnapshot().totalCount).toBe(400);
    g.grid.destroy();
  });
});

describe("review: rows on screen", () => {
  it("R1 a block left stale by an earlier apply does not repaint with a waiting value", async () => {
    const g = await openLive(400, {}, PAGED);
    await g.scroll(100);
    await g.scroll(0);
    g.server.emit([insert(g, "a", -1)]);
    await g.grid.applyPending();
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    g.server.emit([set(g, "r102", 7)]);
    g.net.ms = 300;
    await g.clock.run(300);
    g.grid.setViewport({ scrollTop: 100 * ROW });
    await g.clock.run(100);
    const before = painted(g);
    await g.clock.run(1_500);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });
  it("R2 the same with a waiting insert: rows do not move", async () => {
    const g = await openLive(400, {}, PAGED);
    await g.scroll(100);
    await g.scroll(0);
    g.server.emit([insert(g, "a", -1)]);
    await g.grid.applyPending();
    await g.clock.run(1_000);
    g.server.emit([insert(g, "b", 103.5)]);
    g.net.ms = 300;
    await g.clock.run(300);
    g.grid.setViewport({ scrollTop: 100 * ROW });
    await g.clock.run(100);
    const before = ids(g);
    await g.clock.run(1_500);
    expect(ids(g)).toEqual(before);
    g.grid.destroy();
  });
  it("R3 a patch that comes right after an apply waits, also when that apply reads blocks again", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([insert(g, "a", -1)]);
    await g.grid.applyPending();
    g.server.emit([insert(g, "b", 3.5), set(g, "r1", 9)]);
    const before = painted(g);
    await g.clock.run(1_500);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });
  it("R4 grouped: rows on screen stay when another page of the group repeats them", async () => {
    const g = await openLive(400, {}, { ...PAGED, groupBy: ["region"] });
    g.grid.toggleGroup(g.grid.getSnapshot().rows[0]!.rowId);
    await g.clock.run(1_000);
    await g.scroll(20);
    await g.scroll(32);
    g.server.emit(Array.from({ length: 30 }, (_, i) => insert(g, `x${i}`, -1 - i)));
    g.net.ms = 300;
    await g.clock.run(300);
    g.grid.setViewport({ scrollTop: 40 * ROW });
    await g.clock.run(100);
    const before = painted(g);
    await g.clock.run(2_000);
    // Ten of the twelve rows are loading slots now, and nothing is on its way.
    expect(g.log.filter((r) => r.open)).toEqual([]);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });
  it("R5 grouped: the count of the view stays while patches wait", async () => {
    const g = await openLive(400, {}, { ...PAGED, groupBy: ["region"] });
    g.grid.toggleGroup(g.grid.getSnapshot().rows[0]!.rowId);
    await g.clock.run(1_000);
    const size = g.grid._displayRows().size();
    g.server.emit(Array.from({ length: 30 }, (_, i) => insert(g, `x${i}`, 1000 + i)));
    await g.scroll(100);
    expect(g.grid._displayRows().size()).toBe(size);
    g.grid.destroy();
  });
  it("R6 pinned rows stay while changes wait", async () => {
    const g = await openLive(400, {}, PAGED);
    const base = g.connect(g.server);
    const sum = () => g.server.rows.reduce((n, r) => n + r.v, 0);
    const adapter = {
      ...base,
      capabilities: { ...base.capabilities, pinnedRows: true },
      getRows: async (q: never, ctx: never) => {
        const total = sum();
        const r = await base.getRows(q, ctx);
        return r.ok
          ? {
              ...r,
              value: { ...r.value, pinnedBottom: [{ ...g.server.rows[0]!, id: "sum", v: total }] },
            }
          : r;
      },
    };
    g.grid.setAdapter(adapter as never);
    await g.clock.run(1_000);
    const bottom = () => JSON.stringify(g.grid.getSnapshot().pinnedBottom);
    const before = bottom();
    expect(before).toContain("sum");
    g.server.emit([set(g, "r1", 500)]);
    await g.scroll(100);
    expect(live(g).stale).toBe(true);
    expect(bottom()).toBe(before);
    g.grid.destroy();
  });
});

describe("review: order", () => {
  it("O1 defer to apply while applyPending reads: the older patch does not win", async () => {
    const g = await openLive();
    g.net.ms = 500;
    g.grid.markStale();
    void g.grid.applyPending();
    await g.clock.run(100);
    g.server.emit([set(g, "r1", 1)]);
    g.grid.setLiveMode("apply");
    g.server.emit([set(g, "r1", 2)]);
    await g.clock.run(3_000);
    expect(value(g, "r1")).toBe(2);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
  it("O2 insert then delete of one row, a move out and back", async () => {
    const g = await openLive();
    const patches = [insert(g, "new", 2.5)];
    patches.push(remove(g, "new"));
    g.server.emit(patches);
    const out = inOrder(g)[3]!;
    out.pos = 50.5;
    g.server.emit([{ kind: "row-move", rowId: "r3", fromIndex: 3, toIndex: 50 }]);
    out.pos = 3;
    g.server.emit([{ kind: "row-move", rowId: "r3", fromIndex: 50, toIndex: 3 }]);
    const r = await g.grid.applyPending();
    expect(r).toEqual({ ok: true, value: { changedRowIds: [] } });
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    g.grid.destroy();
  });
  it("O3 two waits in a row with answers between them", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([insert(g, "a", 1.5), set(g, "r205", 1)]);
    await g.scroll(200);
    g.server.emit([set(g, "r205", 2), remove(g, "r207")]);
    g.net.ms = 400;
    const first = g.grid.applyPending();
    await g.clock.run(50);
    g.server.emit([set(g, "r205", 3), insert(g, "b", 206.5)]);
    await g.clock.run(2_000);
    expect((await first).ok).toBe(true);
    void g.grid.applyPending();
    await g.clock.run(2_000);
    expect(value(g, "r205")).toBe(3);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("review: selection and lifecycle", () => {
  it("L1 refresh() while the delete of a selected row waits prunes the selection", async () => {
    const g = await openLive();
    g.grid.setSelection({ kind: "explicit", rowIds: new Set(["r1", "r2"]) });
    g.server.emit([remove(g, "r1")]);
    g.grid.refresh();
    await g.clock.run(1_000);
    expect(ids(g)).not.toContain("r1");
    expect(selected(g)).toEqual(["r2"]);
    g.grid.destroy();
  });
  it("L1b a new sort while the delete of a selected row waits prunes the selection", async () => {
    const g = await openLive();
    g.grid.setSelection({ kind: "explicit", rowIds: new Set(["r1", "r2"]) });
    g.server.emit([remove(g, "r1")]);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(1_000);
    expect(selected(g)).toEqual(["r2"]);
    g.grid.destroy();
  });
  it("L2 applyPending after maxPending prunes a deleted row from the selection", async () => {
    const g = await openLive(100, { maxPending: 2 });
    g.grid.setSelection({ kind: "explicit", rowIds: new Set(["r1", "r2"]) });
    g.server.emit([remove(g, "r1"), set(g, "r5", 1), set(g, "r6", 1)]);
    await g.clock.run(100);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(ids(g)).not.toContain("r1");
    expect(selected(g)).toEqual(["r2"]);
    g.grid.destroy();
  });
  it("L4 a refresh that fails does not lose what waited", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5)]);
    g.net.result = "error";
    g.grid.refresh();
    await g.clock.run(1_000);
    expect(value(g, "r1")).toBe(0);
    expect(live(g).stale).toBe(true);
    g.grid.destroy();
  });
  it("L5 another adapter without subscribe starts clean", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5)]);
    const { subscribe: _, ...rest } = g.connect(g.server);
    g.grid.setAdapter(rest as never);
    await g.clock.run(1_000);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
  it("L6 destroy leaves no timer that touches the grid; highlights end", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5)]);
    await g.grid.applyPending();
    g.server.emit([set(g, "r2", 5)]);
    g.grid.destroy();
    await g.clock.run(20_000);
    expect((g.clock as unknown as { tasks: unknown[] }).tasks).toHaveLength(0);
  });
  it("L7 an unrelated failed block outside the window does not fail an apply", async () => {
    const g = await openLive(400, {}, PAGED);
    g.net.result = "error";
    await g.scroll(200);
    g.net.result = "ok";
    await g.scroll(0);
    g.grid.markStale();
    const done = g.grid.applyPending();
    await g.clock.run(1_000);
    expect((await done).ok).toBe(true);
    expect(live(g).stale).toBe(false);
    g.grid.destroy();
  });
  it("L8 applyState with another sort replaces what waits", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5), insert(g, "new", 1.5)]);
    const state = g.grid.getState();
    g.grid.applyState({ ...state, sort: [{ field: "n", direction: "desc" }] });
    await g.clock.run(1_000);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});
