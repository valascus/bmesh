/** Deferred live mode (P8 stream c): D-21, master plan §7.14 and §8.9, E-123..E-128, E-171. */
import { describe, expect, it, vi } from "vitest";
import { open, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { encodePathKey } from "../group-tree/path-key";
import { materialiseSelection } from "../selection/materialise";
import { selectRange } from "../selection/range-resolver";
import { scopedSelection } from "../selection/selection-store";
import { deferredLive } from "./deferred-live";
import type { LiveOptions } from "./live-model";
import type { LivePatch } from "./patch";
import { internalOf } from "../grid/internal-grid-api";

const rowsOf = (count: number): Partial<Item>[] => Array.from({ length: count }, () => ({}));
type Opened = Awaited<ReturnType<typeof open>>;

/** Pages of 20 rows, so a scroll has rows to ask for. */
const PAGED = { maxPage: 20 };
const openLive = (
  count = 100,
  live: Partial<LiveOptions> = {},
  config: Parameters<typeof open>[1] = {},
  options: Partial<CreateGridOptions<Item>> = {},
) =>
  open(rowsOf(count), config, {
    live: deferredLive(live),
    selection: scopedSelection(),
    ...options,
  });

const live = (g: Opened) => g.grid.getSnapshot().live!;
const value = (g: Opened, id: string) => g.grid.getCellValue(id, "v");
/** What is painted: ids in the viewport with their values. */
const painted = (g: Opened): string[] => {
  const { rows, rowsStartIndex, viewport } = g.grid.getSnapshot();
  const first = Math.floor(viewport.scrollTop / ROW);
  return rows
    .map((r, i) => {
      const id = r.kind === "placeholder" ? `(${r.state})` : r.rowId;
      return { at: rowsStartIndex + i, text: `${id}=${String(value(g, r.rowId))}` };
    })
    .filter(({ at }) => at >= first && at < first + VISIBLE)
    .map(({ at, text }) => `${at}:${text}`);
};
const ids = (g: Opened): string[] => painted(g).map((p) => p.split(":")[1]!.split("=")[0]!);
const inOrder = (g: Opened): Item[] => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const serverIds = (g: Opened, from: number): string[] =>
  inOrder(g)
    .slice(from, from + VISIBLE)
    .map((r) => r.id);

const set = (g: Opened, id: string, v: number): LivePatch<Item> => {
  const i = g.server.rows.findIndex((r) => r.id === id);
  const previousValue = g.server.rows[i]!.v;
  g.server.rows[i] = { ...g.server.rows[i]!, v };
  return { kind: "cell-update", rowId: id, field: "v", value: v, previousValue };
};
const insert = (g: Opened, id: string, pos: number): LivePatch<Item> => {
  const row: Item = { id, region: "R0", account: "A0", desk: null, n: 0, v: 0, pos };
  g.server.rows.push(row);
  const index = inOrder(g).indexOf(row);
  return { kind: "row-insert", rowId: id, row, index };
};
const remove = (g: Opened, id: string): LivePatch<Item> => {
  const sorted = inOrder(g);
  const index = sorted.findIndex((r) => r.id === id);
  const row = sorted[index]!;
  g.server.rows = g.server.rows.filter((r) => r !== row);
  return { kind: "row-delete", rowId: id, row, index };
};

const selected = (g: Opened): string[] => [...g.grid.getSelection().include.keys()];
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

describe("deferred live mode", () => {
  it("T-LV-01 patches wait: nothing on screen changes, stale and the count do", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const g = await openLive();
    expect(live(g)).toEqual({
      mode: "defer",
      stale: false,
      pendingCount: 0,
      staleSince: undefined,
      reason: undefined,
    });
    const before = painted(g);
    const { rows } = g.grid.getSnapshot();
    const sent = g.log.length;
    g.server.emit([set(g, "r1", 5), insert(g, "new", 2.5), remove(g, "r4")]);
    expect(live(g)).toEqual({
      mode: "defer",
      stale: true,
      pendingCount: 3,
      staleSince: 1_700_000_000_000,
      reason: "patches",
    });
    await g.clock.run(5_000);
    expect(painted(g)).toEqual(before);
    expect(g.grid.getSnapshot().rows).toBe(rows);
    expect(g.log).toHaveLength(sent);
    vi.restoreAllMocks();
    g.grid.destroy();
  });

  it("T-LV-01 a burst on one cell is one pending change with the first and last value", async () => {
    const g = await openLive();
    for (let v = 1; v <= 50; v += 1) g.server.emit([set(g, "r1", v)]);
    await g.clock.run(20);
    expect(live(g).pendingCount).toBe(1);
    await g.grid.applyPending();
    expect(g.grid.getLastChange("r1", "v")).toMatchObject({ previousValue: 0, value: 50 });
    g.grid.destroy();
  });

  it("T-LV-02 applyPending applies the patches in order and names the changed rows", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5)]);
    g.server.emit([insert(g, "new", 2.5)]);
    g.server.emit([set(g, "new", 7), set(g, "r1", 6), remove(g, "r4")]);
    const result = await g.grid.applyPending();
    expect(result.ok && [...result.value.changedRowIds].sort()).toEqual(["new", "r1"]);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0, staleSince: undefined });
    expect(ids(g)).toEqual(serverIds(g, 0));
    expect(value(g, "r1")).toBe(6);
    expect(value(g, "new")).toBe(7);
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-02 after a sort, a filter and a refresh the last value told wins, also a lower one", async () => {
    // The steps of soak seed 920315: the row comes and changes, is read again, and changes once more.
    const g = await openLive();
    g.server.emit([insert(g, "new", 2.5), set(g, "new", 717)]);
    g.grid.setSort([{ field: "account", direction: "asc" }]);
    await g.clock.run(1_000);
    g.grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 0 } });
    await g.clock.run(1_000);
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(1_000);
    expect(value(g, "new")).toBe(717);
    g.server.emit([set(g, "new", 45)]);
    expect(value(g, "new")).toBe(717);
    await g.grid.applyPending();
    expect(value(g, "new")).toBe(45);
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-02 value patches need no request, and nothing pending does nothing", async () => {
    const g = await openLive();
    const sent = g.log.length;
    g.server.emit([set(g, "r1", 5)]);
    expect((await g.grid.applyPending()).ok).toBe(true);
    expect(await g.grid.applyPending()).toEqual({ ok: true, value: { changedRowIds: [] } });
    await g.clock.run(1_000);
    expect(g.log).toHaveLength(sent);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-02 a patch older than the answer that brought the row is not applied to it", async () => {
    const g = await openLive(400, {}, PAGED);
    const late = set(g, "r200", 1);
    g.server.emit([late]);
    // The server moved on; the patch that says so is still on its way.
    set(g, "r200", 2);
    await g.scroll(195);
    expect(value(g, "r200")).toBe(0); // as when the first change came
    await g.grid.applyPending();
    expect(value(g, "r200")).toBe(2);
    await g.clock.run(1_000);
    expect(value(g, "r200")).toBe(2);
    g.grid.destroy();
  });

  it("T-LV-02 a patch that came while the answer was on its way is applied to it", async () => {
    const g = await openLive(400, {}, PAGED);
    g.net.ms = 300;
    await g.clock.run(300);
    g.grid.setViewport({ scrollTop: 195 * ROW });
    await g.clock.run(100);
    g.server.emit([set(g, "r200", 9)]);
    await g.clock.run(1_000);
    expect(value(g, "r200")).toBe(0);
    await g.grid.applyPending();
    expect(value(g, "r200")).toBe(9);
    g.grid.destroy();
  });

  it("T-LV-02 a pending patch does not reach an answer that was asked for after it", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([set(g, "r200", 1)]);
    set(g, "r200", 2);
    g.net.ms = 300;
    await g.clock.run(300);
    g.grid.setViewport({ scrollTop: 195 * ROW });
    await g.clock.run(100);
    await g.grid.applyPending(); // the answer with 2 is on its way
    await g.clock.run(1_000);
    expect(value(g, "r200")).toBe(2);
    g.grid.destroy();
  });

  it("T-LV-03 markStale without patches: applyPending reads the window again, once", async () => {
    const g = await openLive();
    g.grid.markStale("operation");
    expect(live(g)).toMatchObject({ stale: true, pendingCount: 0, reason: "marked" });
    set(g, "r3", 8);
    const before = painted(g);
    await g.clock.run(3_000);
    expect(painted(g)).toEqual(before);
    const sent = g.log.length;
    const done = g.grid.applyPending();
    expect(g.grid.applyPending()).toBe(done);
    expect(live(g).stale).toBe(true);
    await g.clock.run(1_000);
    expect(await done).toEqual({ ok: true, value: { changedRowIds: ["r3"] } });
    expect(g.log.slice(sent).map((r) => r.reason?.kind)).toEqual(["apply-pending"]);
    expect(live(g)).toMatchObject({ stale: false, reason: undefined });
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-03 an invalidate of the adapter counts as one and takes the place of the patches", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5), set(g, "r2", 5)]);
    for (const o of g.server.observers) o.onInvalidate?.("moved");
    g.server.emit([set(g, "r3", 5)]);
    await g.clock.run(1_000);
    expect(live(g)).toMatchObject({ stale: true, pendingCount: 1, reason: "invalidate" });
    expect(value(g, "r1")).toBe(0);
    const done = g.grid.applyPending();
    await g.clock.run(1_000);
    const result = await done;
    expect(result.ok && [...result.value.changedRowIds].sort()).toEqual(["r1", "r2", "r3"]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-04 a query change reads everything: what was pending is dropped, also for an undo", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5), insert(g, "new", 0.5)]);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    expect(live(g).stale).toBe(true); // until the answer is here
    await g.clock.run(1_000);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    expect(g.problems()).toEqual([]);
    g.server.emit([set(g, "r2", 5)]);
    g.grid.setSort(undefined);
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-04 a sort that is undone before its answer: the kept rows are read again", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5), remove(g, "r3")]);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(40);
    g.grid.setSort(undefined);
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(value(g, "r1")).toBe(5);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-05 changed rows are highlighted for their time, longer when they change again", async () => {
    const g = await openLive(100, {
      changedHighlight: { className: "changed", ttlMs: 1_000 },
    });
    const marked = () => [...g.grid.getSnapshot().highlights.keys()].sort();
    g.server.emit([set(g, "r1", 1), set(g, "r2", 1)]);
    await g.grid.applyPending();
    expect(marked()).toEqual(["r1", "r2"]);
    await g.clock.run(600);
    g.server.emit([set(g, "r2", 2)]);
    await g.grid.applyPending();
    await g.clock.run(600);
    expect(marked()).toEqual(["r2"]);
    await g.clock.run(600);
    expect(marked()).toEqual([]);
    g.grid.highlight(["r5"], "mine", { ttlMs: 100 });
    g.grid.highlight(["r6"], "mine");
    await g.clock.run(200);
    expect(marked()).toEqual(["r6"]);
    g.grid.destroy();
  });

  it("T-LV-05 the default is bmesh-row-changed for 8 s; false turns it off", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 1)]);
    await g.grid.applyPending();
    expect(g.grid.getSnapshot().highlights.get("r1")).toEqual(new Set(["bmesh-row-changed"]));
    await g.clock.run(7_900);
    expect(g.grid.getSnapshot().highlights.size).toBe(1);
    await g.clock.run(200);
    expect(g.grid.getSnapshot().highlights.size).toBe(0);
    g.grid.destroy();
    const off = await openLive(100, { changedHighlight: false });
    off.server.emit([set(off, "r1", 1)]);
    await off.grid.applyPending();
    expect(off.grid.getSnapshot().highlights.size).toBe(0);
    off.grid.destroy();
  });

  it("T-LV-06 rows inserted above the viewport keep the first visible row in its place", async () => {
    const g = await openLive(400);
    await g.scroll(100);
    const before = ids(g);
    const offset = 100 * ROW - g.grid.getScroll().top;
    g.server.emit([insert(g, "a", -1), insert(g, "b", -2), insert(g, "c", -3)]);
    await g.clock.run(500);
    expect(ids(g)).toEqual(before);
    await g.grid.applyPending();
    expect(ids(g)).toEqual(before);
    expect(103 * ROW - g.grid.getScroll().top).toBe(offset);
    await g.clock.run(1_000);
    expect(ids(g)).toEqual(before);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-06 while inserts wait, scrolling continues the list where it was", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit(Array.from({ length: 60 }, (_, i) => insert(g, `x${i}`, -1 - i)));
    const total = g.grid.getSnapshot().totalCount;
    for (let top = 0; top <= 200; top += 40) {
      await g.scroll(top);
      expect(ids(g)).toEqual(Array.from({ length: VISIBLE }, (_, i) => `r${top + i}`));
    }
    expect(g.grid.getSnapshot().totalCount).toBe(total);
    const before = ids(g);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(ids(g)).toEqual(before);
    expect(g.grid.getSnapshot().totalCount).toBe(460);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-06 an answer that contradicts the rows on screen marks the list stale instead", async () => {
    const g = await openLive(400, {}, PAGED);
    await g.scroll(28);
    const before = painted(g);
    // 30 new rows that nobody announced: the next pages repeat rows that are on screen.
    for (let i = 0; i < 30; i += 1) insert(g, `x${i}`, -1 - i);
    g.grid.setViewport({ scrollTop: 40 * ROW });
    await g.clock.run(1_000);
    const shown = new Map(painted(g).map((p) => p.split(":") as [string, string]));
    for (const line of before) {
      const [at, text] = line.split(":") as [string, string];
      if (shown.has(at)) expect(`${at}:${shown.get(at)}`).toBe(`${at}:${text}`);
    }
    await g.scroll(60);
    await g.scroll(90);
    expect(live(g)).toMatchObject({ stale: true, reason: "marked" });
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-06 rows on screen keep their values when another page repeats them", async () => {
    const g = await openLive(400, {}, PAGED);
    await g.scroll(28);
    // Rows 80 to 99 of the server are r45 to r64 now.
    for (let i = 0; i < 35; i += 1) insert(g, `x${i}`, -1 - i);
    for (let i = 28; i < 60; i += 1) set(g, `r${i}`, 9);
    g.grid.setViewport({ scrollTop: 40 * ROW });
    await g.clock.run(1_000);
    expect(painted(g)).toEqual(Array.from({ length: VISIBLE }, (_, i) => `${40 + i}:r${40 + i}=0`));
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-06 rows on screen stay when an answer says that the list is shorter now", async () => {
    const g = await openLive(400, {}, PAGED);
    await g.scroll(300);
    const before = ids(g);
    g.server.rows = g.server.rows.slice(0, 250);
    g.grid.setViewport({ scrollTop: 304 * ROW });
    await g.clock.run(300);
    g.grid.setViewport({ scrollTop: 290 * ROW });
    await g.clock.run(1_000);
    g.grid.setViewport({ scrollTop: 300 * ROW });
    await g.clock.run(1_000);
    expect(ids(g)).toEqual(before);
    expect(live(g)).toMatchObject({ stale: true, reason: "marked" });
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(g.grid.getSnapshot().totalCount).toBe(250);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-06 an insert in a page that was read later is counted once", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([insert(g, "new", 204.5)]);
    await g.scroll(200);
    expect(ids(g)).toEqual(Array.from({ length: VISIBLE }, (_, i) => `r${200 + i}`));
    await g.scroll(0);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(g.grid.getSnapshot().totalCount).toBe(401);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-07 more than maxPending patches become one pending invalidate", async () => {
    const g = await openLive(100, { maxPending: 3 });
    const events: string[] = [];
    g.grid.events.diagnostic.subscribe((e) => events.push(e.kind));
    g.server.emit([set(g, "r1", 1), set(g, "r2", 1), set(g, "r3", 1)]);
    expect(live(g)).toMatchObject({ pendingCount: 3, reason: "patches" });
    g.server.emit([set(g, "r4", 1), set(g, "r5", 1)]);
    await g.clock.run(100);
    expect(live(g)).toMatchObject({ pendingCount: 1, reason: "invalidate" });
    expect(events).toEqual(["patch-queue-overwhelmed"]);
    expect(value(g, "r1")).toBe(0);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-09 a failed revalidation stays stale with an inline error; try again repeats it", async () => {
    const g = await openLive();
    g.grid.markStale();
    set(g, "r3", 8);
    g.net.result = "error";
    const done = g.grid.applyPending();
    await g.clock.run(1_000);
    expect(await done).toMatchObject({ ok: false, error: { kind: "network" } });
    expect(live(g)).toMatchObject({ stale: true, reason: "marked" });
    expect(g.grid.getSnapshot().queryState).toMatchObject({
      kind: "success",
      blockError: { kind: "network" },
    });
    expect(value(g, "r3")).toBe(0);
    g.net.result = "ok";
    g.grid.retry();
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-09 patches that come during the revalidation wait for the next one", async () => {
    const g = await openLive();
    g.grid.markStale();
    const done = g.grid.applyPending();
    await g.clock.run(50);
    g.server.emit([set(g, "r3", 8)]);
    await g.clock.run(1_000);
    expect((await done).ok).toBe(true);
    expect(live(g)).toMatchObject({ stale: true, pendingCount: 1, reason: "patches" });
    await g.grid.applyPending();
    expect(value(g, "r3")).toBe(8);
    expect(live(g).stale).toBe(false);
    g.grid.destroy();
  });

  it("T-LV-10 the selection changes when a deferred delete is applied, not before", async () => {
    const g = await openLive();
    g.grid.selectRows(["r1", "r2"]);
    g.server.emit([remove(g, "r1"), set(g, "r2", 3)]);
    await g.clock.run(1_000);
    expect(selected(g)).toEqual(["r1", "r2"]);
    expect(g.grid.getRow("r2")!.v).toBe(0);
    await g.grid.applyPending();
    expect(selected(g)).toEqual(["r2"]);
    expect(g.grid.getRow("r2")!.v).toBe(3);
    g.grid.destroy();
  });

  it("T-LV-11 switching to apply applies what waits; switching back defers again", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 1)]);
    expect(g.grid.setLiveMode("apply").ok).toBe(true);
    expect(live(g)).toMatchObject({ mode: "apply", stale: false });
    expect(value(g, "r1")).toBe(1);
    g.server.emit([set(g, "r1", 2)]);
    expect(value(g, "r1")).toBe(1);
    g.grid.setLiveMode("defer"); // what came before the switch is applied
    expect(value(g, "r1")).toBe(2);
    g.server.emit([set(g, "r1", 3)]);
    await g.clock.run(100);
    expect(value(g, "r1")).toBe(2);
    expect(live(g)).toMatchObject({ mode: "defer", pendingCount: 1 });
    g.grid.destroy();
  });

  it("T-LV-13 refresh() clears stale and drops the queue; one revalidation", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 1), set(g, "r2", 1), set(g, "r3", 1)]);
    const sent = g.log.length;
    expect(g.grid.refresh().ok).toBe(true);
    expect(live(g).stale).toBe(true); // until the answer is here
    await g.clock.run(1_000);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0, staleSince: undefined });
    expect(g.log.slice(sent).map((r) => r.reason?.kind)).toEqual(["refresh"]);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-13 a refresh, a reset and a stop during applyPending settle its promise", async () => {
    for (const how of ["refresh", "reset", "stop", "query", "destroy"] as const) {
      const g = await openLive();
      g.grid.markStale();
      set(g, "r1", 4);
      const done = g.grid.applyPending();
      if (how === "refresh") g.grid.refresh();
      if (how === "reset") g.grid.refresh({ mode: "reset" });
      if (how === "stop") g.grid.stop();
      if (how === "query") g.grid.setSort([{ field: "n", direction: "desc" }]);
      if (how === "destroy") g.grid.destroy();
      await g.clock.run(1_000);
      expect((await done).ok, how).toBe(how === "refresh" || how === "reset");
      if (how === "destroy") continue;
      if (how === "stop") {
        expect(live(g).stale).toBe(true);
        expect(await g.grid.applyPending()).toMatchObject({ error: { kind: "lifecycle" } });
        g.grid.start();
        await g.clock.run(1_000);
      }
      expect(live(g).stale, how).toBe(false);
      expect(g.problems(), how).toEqual([]);
      g.grid.destroy();
    }
  });

  it("T-LV-13 stop drops the queue and start reads again; setAdapter starts clean", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 1)]);
    g.grid.stop();
    set(g, "r2", 2);
    g.grid.start();
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.server.emit([set(g, "r1", 3)]);
    expect(live(g).stale).toBe(true);
    g.grid.setAdapter(g.connect(g.server));
    expect(live(g)).toMatchObject({ mode: "defer", stale: false, pendingCount: 0 });
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-13 grouped views: row patches revalidate, a group-update paints at once", async () => {
    const g = await openLive(60, {}, { groupBy: ["region"] });
    const [group] = g.grid.getSnapshot().rows;
    const count = () => {
      const row = g.grid.getSnapshot().rows[0]!;
      return row.kind === "group" ? row.group.rowCount : undefined;
    };
    const pathKey = encodePathKey([{ field: "region", value: "R0" }]);
    g.server.emit([{ kind: "group-update", pathKey, rowCount: 61 }]);
    await g.clock.run(1_000);
    expect(count()).toBe(60);
    const sent = g.log.length;
    await g.grid.applyPending();
    expect(count()).toBe(61);
    await g.clock.run(1_000);
    expect(g.log).toHaveLength(sent);
    g.server.emit([remove(g, "r5")]);
    await g.clock.run(1_000);
    expect(count()).toBe(61);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(count()).toBe(59);
    expect(g.log.slice(sent).map((r) => r.reason?.kind)).toEqual(["apply-pending"]);
    expect(group!.kind).toBe("group");
    g.grid.destroy();
  });

  it("T-LV-02 rows that only made room are neither counted nor reported as changed", async () => {
    // This adapter also sends a move for every row whose index changed.
    const rows = Array.from({ length: 50 }, (_, i) => ({ id: `r${i}`, n: i }));
    const adapter = new InMemoryAdapter({
      rows,
      columns: [{ id: "n", field: "n", type: "number" }],
      getRowId: (r: { id: string }) => r.id,
    });
    const grid = createGrid({
      adapter,
      getRowId: (r: { id: string }) => r.id,
      live: deferredLive(),
    });
    await vi.waitFor(() => expect(grid.getLoadedRows()).toHaveLength(50));
    adapter.setData([{ id: "new", n: -1 }, ...rows]);
    expect(grid.getSnapshot().live!.pendingCount).toBe(1);
    expect(await grid.applyPending()).toEqual({ ok: true, value: { changedRowIds: ["new"] } });
    const now = [{ id: "new", n: -1 }, ...rows];
    adapter.setData([...now.slice(0, 5), now[20]!, ...now.slice(5, 20), ...now.slice(21)]);
    expect(grid.getSnapshot().live!.pendingCount).toBe(1);
    expect(await grid.applyPending()).toEqual({ ok: true, value: { changedRowIds: ["r19"] } });
    expect(grid.getLoadedRowIds().slice(4, 7)).toEqual(["r3", "r19", "r4"]);
    grid.destroy();
  });

  it("without the option a grid has no deferred mode and says so", async () => {
    const adapter = new InMemoryAdapter({
      rows: [{ id: "a" }],
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId: (r) => r.id,
    });
    const grid = createGrid({ adapter, getRowId: (r: { id: string }) => r.id });
    const warnings: string[] = [];
    grid.diagnostics.subscribeWarnings((w) => warnings.push(w.kind));
    expect(grid.getSnapshot().live).toBeUndefined();
    expect(grid.setLiveMode("defer")).toMatchObject({ error: { kind: "validation" } });
    expect(await grid.applyPending()).toMatchObject({ error: { kind: "validation" } });
    grid.markStale();
    expect(warnings).toEqual(["option-missing"]);
    grid.destroy();
  });
});

describe("deferred live mode: scrolling while changes wait", () => {
  it("T-LV-14 no row is skipped after a page that contains a waiting insert", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([insert(g, "new", 204.5)]);
    const read = await readThrough(g, 180, 260);
    const missing = Array.from({ length: 80 }, (_, i) => `r${180 + i}`).filter(
      (id) => !read.includes(id),
    );
    expect(missing).toEqual([]);
    g.grid.destroy();
  });
  it("T-LV-14 no row is skipped with the default pages of 500 rows", async () => {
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
  it("T-LV-14 a page that lacks a row whose delete waits leaves no loading slot after it", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([remove(g, "r205")]);
    await g.scroll(200);
    await g.scroll(214);
    expect(ids(g).filter((id) => id.startsWith("("))).toEqual([]);
    g.grid.destroy();
  });
  it("T-LV-14 the end of the list with a waiting delete near it shows no endless loading row", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([remove(g, "r395")]);
    await g.scroll(388);
    expect(ids(g).filter((id) => id.startsWith("("))).toEqual([]);
    g.grid.destroy();
  });
  it("T-LV-15 after maxPending is passed the list continues where it was", async () => {
    const g = await openLive(400, { maxPending: 20 }, PAGED);
    g.server.emit(Array.from({ length: 30 }, (_, i) => insert(g, `x${i}`, -1 - i)));
    await g.clock.run(100);
    expect(live(g).reason).toBe("invalidate");
    const read = await readThrough(g, 0, 120);
    expect(read).toEqual(Array.from({ length: read.length }, (_, i) => `r${i}`));
    g.grid.destroy();
  });
  it("T-LV-15 the same with deletes: no row is skipped", async () => {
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
  it("T-LV-14 a cursor view: insert inside a page to come", async () => {
    const g = await openLive(150, {}, { ...PAGED, pagination: "cursor" });
    g.server.emit([insert(g, "new", 64.5), remove(g, "r70")]);
    const read = await readThrough(g, 0, 120);
    const missing = Array.from({ length: 120 }, (_, i) => `r${i}`).filter(
      (id) => id !== "r70" && !read.includes(id),
    );
    expect(missing).toEqual([]);
    g.grid.destroy();
  });
  it("T-LV-15 the count stays while an invalidate waits", async () => {
    const g = await openLive(400, {}, PAGED);
    for (const o of g.server.observers) o.onInvalidate?.("x");
    for (let i = 0; i < 30; i += 1) insert(g, `x${i}`, 1000 + i);
    await g.scroll(100);
    expect(g.grid.getSnapshot().totalCount).toBe(400);
    g.grid.destroy();
  });
});

describe("deferred live mode: rows on screen", () => {
  it("T-LV-16 a block left stale by an earlier apply does not repaint with a waiting value", async () => {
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
  it("T-LV-16 nor does it move rows for a waiting insert", async () => {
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
  it("T-LV-16 a patch that comes right after an apply waits, also when that apply reads blocks again", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([insert(g, "a", -1)]);
    await g.grid.applyPending();
    g.server.emit([insert(g, "b", 3.5), set(g, "r1", 9)]);
    const before = painted(g);
    await g.clock.run(1_500);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });
  it("T-LV-17 grouped: rows on screen stay when another page of the group repeats them", async () => {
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
  it("T-LV-17 grouped: past the loaded rows a newer list is read, and the mark stays", async () => {
    const g = await openLive(400, {}, { ...PAGED, groupBy: ["region"] });
    g.grid.toggleGroup(g.grid.getSnapshot().rows[0]!.rowId);
    await g.clock.run(1_000);
    const size = internalOf(g.grid)._displayRows().size();
    g.server.emit(Array.from({ length: 30 }, (_, i) => insert(g, `x${i}`, 1000 + i)));
    await g.scroll(8);
    expect(internalOf(g.grid)._displayRows().size()).toBe(size);
    await g.scroll(100);
    expect(ids(g).filter((id) => id.startsWith("("))).toEqual([]);
    expect(internalOf(g.grid)._displayRows().size()).toBe(size + 30);
    expect(live(g)).toMatchObject({ stale: true, reason: "marked" });
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
  it("T-LV-18 pinned rows stay while changes wait", async () => {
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

describe("deferred live mode: order", () => {
  it("T-LV-19 defer to apply while applyPending reads: the older patch does not win", async () => {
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
  it("T-LV-19 insert then delete of one row, a move out and back", async () => {
    const g = await openLive();
    const patches = [insert(g, "new", 2.5)];
    patches.push(remove(g, "new"));
    g.server.emit(patches);
    const out = inOrder(g)[3]!;
    out.pos = 50.5;
    g.server.emit([{ kind: "row-move", rowId: "r3", fromIndex: 3, toIndex: 50 }]);
    out.pos = 3;
    g.server.emit([{ kind: "row-move", rowId: "r3", fromIndex: 50, toIndex: 3 }]);
    // A row that moves twice is not placed step by step: the rows are read again first.
    const applied = g.grid.applyPending();
    await g.clock.run(1_000);
    expect(await applied).toEqual({ ok: true, value: { changedRowIds: [] } });
    expect(g.problems()).toEqual([]);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    g.grid.destroy();
  });
  it("T-LV-19 two waits in a row with answers between them", async () => {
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

describe("deferred live mode: selection and lifecycle", () => {
  it("T-LV-20 refresh() while the delete of a selected row waits prunes the selection", async () => {
    const g = await openLive();
    g.grid.selectRows(["r1", "r2"]);
    g.server.emit([remove(g, "r1")]);
    g.grid.refresh();
    await g.clock.run(1_000);
    expect(ids(g)).not.toContain("r1");
    expect(selected(g)).toEqual(["r2"]);
    g.grid.destroy();
  });
  it("T-LV-20 a new sort while the delete of a selected row waits prunes the selection", async () => {
    const g = await openLive();
    g.grid.selectRows(["r1", "r2"]);
    g.server.emit([remove(g, "r1")]);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(1_000);
    expect(selected(g)).toEqual(["r2"]);
    g.grid.destroy();
  });
  it("T-LV-20 applyPending after maxPending prunes a deleted row from the selection", async () => {
    const g = await openLive(100, { maxPending: 2 });
    g.grid.selectRows(["r1", "r2"]);
    g.server.emit([remove(g, "r1"), set(g, "r5", 1), set(g, "r6", 1)]);
    await g.clock.run(100);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(ids(g)).not.toContain("r1");
    expect(selected(g)).toEqual(["r2"]);
    g.grid.destroy();
  });
  it("T-LV-21 a refresh that fails does not lose what waited", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5)]);
    g.net.result = "error";
    g.grid.refresh();
    await g.clock.run(1_000);
    expect(value(g, "r1")).toBe(0);
    expect(live(g).stale).toBe(true);
    g.grid.destroy();
  });
  it("T-LV-22 another adapter without subscribe starts clean", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5)]);
    const { subscribe: _, ...rest } = g.connect(g.server);
    g.grid.setAdapter(rest as never);
    await g.clock.run(1_000);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
  it("T-LV-22 destroy leaves no timer that touches the grid; highlights end", async () => {
    const g = await openLive();
    g.server.emit([set(g, "r1", 5)]);
    await g.grid.applyPending();
    g.server.emit([set(g, "r2", 5)]);
    g.grid.destroy();
    await g.clock.run(20_000);
    expect((g.clock as unknown as { tasks: unknown[] }).tasks).toHaveLength(0);
  });
  it("T-LV-22 an unrelated failed block outside the window does not fail an apply", async () => {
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
  it("T-LV-22 applyState with another sort replaces what waits", async () => {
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

describe("deferred live mode: answers and changes that cross", () => {
  it("T-LV-25 a change that comes while a page is on its way: the page is asked for again", async () => {
    const g = await openLive(400, {}, PAGED);
    g.net.ms = 300;
    g.net.late = true; // the answer is read when it is sent: it has the insert
    await g.clock.run(300);
    g.grid.setViewport({ scrollTop: 200 * ROW });
    await g.clock.run(100);
    g.server.emit([insert(g, "new", 150.5)]);
    await g.clock.run(3_000);
    expect(ids(g)).toEqual(Array.from({ length: VISIBLE }, (_, i) => `r${200 + i}`));
    expect(live(g)).toMatchObject({ stale: true, pendingCount: 1, reason: "patches" });
    await g.grid.applyPending();
    await g.clock.run(3_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-25 the first pages of a view: a page of before a change is asked for again", async () => {
    const g = await openLive(400, {}, PAGED);
    // The first page is slow, the second fast; what follows takes 100 ms.
    const delays = [500, 200];
    Object.defineProperty(g.net, "ms", { get: () => delays.shift() ?? 100 });
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(50);
    const row: Item = { ...inOrder(g)[5]!, id: "new", n: 4.5 };
    g.server.rows.push(row);
    g.server.emit([{ kind: "row-insert", rowId: "new", row, index: 5 }]);
    await g.clock.run(5_000);
    expect(ids(g).slice(4, 7)).toEqual(["r4", "new", "r5"]);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-25 without a count: a page that repeats loaded rows is not shown", async () => {
    const g = await openLive(400, {}, { ...PAGED, count: "none" });
    await g.scroll(12);
    const loaded = g.grid.getLoadedRowIds().length;
    for (let i = 0; i < 5; i += 1) insert(g, `x${i}`, -1 - i);
    for (let top = 14; !live(g).stale && top < 60; top += 2) await g.scroll(top);
    expect(live(g)).toMatchObject({ stale: true, reason: "marked" });
    expect(new Set(g.grid.getLoadedRowIds()).size).toBeGreaterThanOrEqual(loaded);
    expect(ids(g).filter((id) => id.startsWith("("))).toEqual([]);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-25 changes without end: the list says that it is stale, and requests stay bounded", async () => {
    const g = await openLive(400, {}, PAGED);
    g.net.ms = 200;
    await g.clock.run(300);
    const sent = g.log.length;
    g.grid.setViewport({ scrollTop: 200 * ROW });
    for (let i = 0; i < 40; i += 1) {
      await g.clock.run(50);
      g.server.emit([insert(g, `x${i}`, i % 2 ? 100 + i / 100 : 201 + i / 100)]);
    }
    await g.clock.run(5_000);
    expect(live(g).stale).toBe(true);
    expect(g.log.length - sent).toBeLessThan(40);
    expect(ids(g).filter((id) => id.startsWith("("))).toEqual([]);
    void g.grid.applyPending();
    await g.clock.run(2_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-25 when positions are lost nothing is requested for the loaded rows", async () => {
    const g = await openLive(400, {}, PAGED);
    for (const o of g.server.observers) o.onInvalidate?.("x");
    const sent = g.log.length;
    await g.scroll(16); // the read-ahead would ask for more
    expect(ids(g)).toEqual(Array.from({ length: VISIBLE }, (_, i) => `r${16 + i}`));
    expect(g.log).toHaveLength(sent);
    await g.scroll(60);
    const reasons = g.log.slice(sent).map(({ reason }) => reason);
    expect(reasons[0]).toMatchObject({ kind: "invalidate", detail: "newer-list" });
    expect(live(g).stale).toBe(true);
    g.grid.destroy();
  });

  it("T-LV-25 a cursor page that is read again for its cursor does not change loaded rows", async () => {
    const g = await openLive(150, {}, { ...PAGED, pagination: "cursor", maxBlocks: 6 });
    for (let top = 0; top <= 60; top += 10) await g.scroll(top);
    const before = painted(g);
    for (let i = 40; i < 80; i += 1) set(g, `r${i}`, 9); // nobody tells
    for (let top = 62; top <= 90; top += 4) {
      const was = new Map(painted(g).map((p) => p.split(":") as [string, string]));
      await g.scroll(top);
      for (const [at, text] of painted(g).map((p) => p.split(":") as [string, string])) {
        if (was.has(at)) expect(`${at}:${text}`).toBe(`${at}:${was.get(at)}`);
      }
    }
    expect(before).toHaveLength(VISIBLE);
    g.grid.destroy();
  });

  it("T-LV-26 a row that waits to move away is shown in its old place", async () => {
    const g = await openLive(400, {}, PAGED);
    const row = inOrder(g)[205]!;
    row.pos = 20.5;
    g.server.emit([{ kind: "row-move", rowId: "r205", fromIndex: 205, toIndex: 21 }]);
    await g.scroll(200);
    expect(ids(g)).toEqual(Array.from({ length: VISIBLE }, (_, i) => `r${200 + i}`));
    expect(live(g)).toMatchObject({ pendingCount: 1, reason: "patches" });
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("deferred live mode: ranges, counts and actions (T-LV-37)", () => {
  /** The ids of the list on screen from `from` to `to`, while the list is the one of the start. */
  const listed = (from: number, to: number): string[] =>
    Array.from({ length: to - from + 1 }, (_, i) => `r${from + i}`);
  /** Selects from a row at the top to one far below; the rows between them are not loaded. */
  const farRange = async (g: Opened, meanwhile?: () => void) => {
    g.grid.selectRows(["r2"]);
    await g.scroll(80);
    const result = selectRange(g.grid, "r82");
    meanwhile?.();
    await g.clock.run(2_000);
    return result;
  };

  it("T-LV-37 a Shift-range over rows that are not loaded selects the list on screen", async () => {
    const g = await openLive(200, {}, {}, { blockCache: { blockSize: 10, maxBlocks: 6 } });
    g.server.emit([insert(g, "a", 39.5), insert(g, "b", 0.5), remove(g, "r50"), remove(g, "r1")]);
    const [moved] = g.server.rows.filter((r) => r.id === "r45");
    const fromIndex = inOrder(g).indexOf(moved!);
    moved!.pos = 150.5;
    const toIndex = inOrder(g).indexOf(moved!);
    g.server.emit([{ kind: "row-move", rowId: "r45", fromIndex, toIndex }]);
    const result = await farRange(g);
    expect(result.status).toBe("ok");
    // Rows that wait to come are not in it; r50, which waits to go, and r45, which waits to move, are.
    expect(new Set(selected(g))).toEqual(new Set(listed(2, 82)));
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(new Set(selected(g))).toEqual(new Set(listed(2, 82).filter((id) => id !== "r50")));
    g.grid.destroy();
  });

  it("T-LV-37 changes that come while a range is read are not selected by it", async () => {
    const g = await openLive(200, {}, {}, { blockCache: { blockSize: 10, maxBlocks: 6 } });
    const result = await farRange(g, () => {
      g.server.emit([insert(g, "a", 39.5)]);
      g.server.emit([insert(g, "b", 0.5), remove(g, "r199")]);
    });
    expect(result.status).toBe("ok");
    expect(new Set(selected(g))).toEqual(new Set(listed(2, 82)));
    g.grid.destroy();
  });

  it("T-LV-37 a range says that the rows changed when nothing tells where they are", async () => {
    const g = await openLive(200, {}, {}, { blockCache: { blockSize: 10, maxBlocks: 6 } });
    const result = await farRange(g, () => {
      for (const o of g.server.observers) o.onInvalidate?.("changed");
    });
    expect(result).toMatchObject({ status: "error" });
    expect(selected(g)).toEqual(["r2"]);
    g.grid.destroy();
  });

  it("T-LV-37 a count is about the list on screen, and approximate, until the changes are applied", async () => {
    const g = await openLive(100);
    g.grid.selectAllMatching();
    await g.clock.run(1_000);
    expect(g.grid.getSelectionCount()).toEqual({ value: 100, precision: "exact" });
    g.server.emit([insert(g, "a", 0.5), insert(g, "b", 0.6), remove(g, "r1")]);
    await g.clock.run(1_000);
    // The list on screen has 100 rows, and an action would get 101.
    expect(g.grid.getSelectionCount()).toEqual({ value: 100, precision: "approximate" });
    await g.grid.applyPending();
    await g.clock.run(1_000);
    expect(g.grid.getSelectionCount()).toEqual({ value: 101, precision: "exact" });
    g.grid.destroy();
  });

  it("T-LV-37 an action gets the rows of the server; one that is gone leaves the selection", async () => {
    const g = await openLive(100);
    g.grid.selectRows(["r1", "r2", "r3"]);
    g.server.emit([remove(g, "r1"), set(g, "r2", 7)]);
    await g.clock.run(100);
    expect(selected(g)).toEqual(["r1", "r2", "r3"]);
    const rows = materialiseSelection(g.grid, { limit: 10 });
    await g.clock.run(1_000);
    const result = await rows;
    expect(result).toMatchObject({ status: "ready" });
    if (result.status !== "ready") return;
    expect(result.rows.map((r) => `${r.id}=${r.v}`)).toEqual(["r2=7", "r3=0"]);
    expect(selected(g)).toEqual(["r2", "r3"]);
    expect(ids(g)).toContain("r1"); // on screen until the app applies
    g.grid.destroy();
  });
});

describe("a refresh that waited for another one", () => {
  it("T-BC-46 does not run after an apply that has read everything", async () => {
    const g = await openLive(
      100,
      { mode: "apply" },
      { ...PAGED, groupBy: ["region"], inline: true },
    );
    g.server.rows = g.server.rows.map((row, i) => ({ ...row, region: `R${100 + i}` }));
    g.grid.refresh();
    await g.clock.run(1000);
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(20); // on its way
    g.grid.setLiveMode("defer");
    g.server.emit([insert(g, "new", 50.5)]);
    // Past the loaded groups: the newer list is to be read when the refresh has landed.
    g.grid.setViewport({ scrollTop: 60 * ROW });
    await g.clock.run(20);
    const applied = g.grid.applyPending();
    await g.clock.run(3000);
    expect((await applied).ok).toBe(true);
    expect(live(g).stale).toBe(false);
    const reasons = g.log.filter((r) => !r.aborted).map(({ reason }) => reason);
    expect(reasons.at(-1)).toMatchObject({ kind: "apply-pending" });
    expect(reasons).not.toContainEqual(expect.objectContaining({ detail: "newer-list" }));
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});
