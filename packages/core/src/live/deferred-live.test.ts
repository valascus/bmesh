/** Deferred live mode (P8 stream c): D-21, master plan §7.14 and §8.9, E-123..E-128, E-171. */
import { describe, expect, it, vi } from "vitest";
import { open, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { encodePathKey } from "../group-tree/path-key";
import { deferredLive } from "./deferred-live";
import type { LiveOptions } from "./live-model";
import type { LivePatch } from "./patch";

const rowsOf = (count: number): Partial<Item>[] => Array.from({ length: count }, () => ({}));
type Opened = Awaited<ReturnType<typeof open>>;

/** Pages of 20 rows, so a scroll has rows to ask for. */
const PAGED = { maxPage: 20 };
const openLive = (
  count = 100,
  live: Partial<LiveOptions> = {},
  config: Parameters<typeof open>[1] = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => open(rowsOf(count), config, { live: deferredLive(live), ...options });

const live = (g: Opened) => g.grid.getSnapshot().live!;
const value = (g: Opened, id: string) => g.grid.getCellValue(id, "v");
/** What is painted: ids in the viewport with their values. */
const painted = (g: Opened): string[] => {
  const { rows, rowsStartIndex, viewport } = g.grid.getSnapshot();
  const first = Math.floor(viewport.scrollTop / ROW);
  return rows
    .map((r, i) => ({ at: rowsStartIndex + i, text: `${r.rowId}=${String(value(g, r.rowId))}` }))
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
    expect(value(g, "r200")).toBe(2);
    const seen: unknown[] = [];
    g.grid.subscribeCell("r200", "v", () => seen.push(value(g, "r200")));
    await g.grid.applyPending();
    await g.clock.run(1_000);
    expect(value(g, "r200")).toBe(2);
    expect(seen).toEqual([]);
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
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.server.emit([set(g, "r2", 5)]);
    g.grid.setSort(undefined);
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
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

  it("T-LV-06 an insert that a later page already showed is counted once", async () => {
    const g = await openLive(400, {}, PAGED);
    g.server.emit([insert(g, "new", 204.5)]);
    await g.scroll(200);
    expect(ids(g)).toContain("new");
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
    g.grid.setSelection({ kind: "explicit", rowIds: new Set(["r1", "r2"]) });
    const selected = () => {
      const { selection } = g.grid.getSnapshot();
      return selection.kind === "explicit" ? [...selection.rowIds] : [];
    };
    g.server.emit([remove(g, "r1"), set(g, "r2", 3)]);
    await g.clock.run(1_000);
    expect(selected()).toEqual(["r1", "r2"]);
    expect(g.grid.getRow("r2")!.v).toBe(0);
    await g.grid.applyPending();
    expect(selected()).toEqual(["r2"]);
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
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0, staleSince: undefined });
    await g.clock.run(1_000);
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
      expect((await done).ok, how).toBe(how === "refresh");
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
