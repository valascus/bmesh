/**
 * Second review of the deferred live mode: every test in "defects" fails on dascode/176cd136 and
 * says what should happen. "controls" pass.
 */
import { describe, expect, it } from "vitest";
import { Clock, open, prng, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "./deferred-live";
import type { LivePatch } from "./patch";

// ─── The repo's own adapter ───────────────────────────────────────────────────
interface R {
  id: string;
  n: number;
}
const inMemory = async (count: number, options: Partial<CreateGridOptions<R>>, sorted = false) => {
  const rows: R[] = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i }));
  const adapter = new InMemoryAdapter<R>({
    rows,
    columns: [{ id: "n", field: "n", type: "number" }],
    getRowId: (r) => r.id,
  });
  const clock = new Clock();
  const newerLists: string[] = [];
  const getRows = adapter.getRows.bind(adapter);
  adapter.getRows = (query, ctx) => {
    const { reason } = (ctx ?? {}) as { reason?: FetchReason };
    if (reason?.kind === "invalidate" && reason.detail === "newer-list") newerLists.push("x");
    return getRows(query, ctx);
  };
  const grid = createGrid<R>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    ...options,
  });
  await clock.run(500);
  if (sorted) grid.setSort([{ field: "n", direction: "asc" }]);
  await clock.run(500);
  const screen = (): [number, string][] => {
    const { rows: own, rowsStartIndex, viewport } = grid.getSnapshot();
    const first = Math.floor(viewport.scrollTop / ROW);
    return own
      .map((r, i): [number, string] => [
        rowsStartIndex + i,
        r.kind === "placeholder" ? `(${r.state})` : r.rowId,
      ])
      .filter(([at]) => at >= first && at < first + VISIBLE);
  };
  const scroll = async (index: number): Promise<void> => {
    grid.setViewport({ scrollTop: index * ROW });
    await clock.run(1_000);
  };
  return { rows, adapter, clock, grid, screen, scroll, newerLists };
};

/** One row of 3000 is deleted, then the user scrolls there. */
const oneDelete = async (options: Partial<CreateGridOptions<R>>) => {
  const g = await inMemory(3_000, options);
  const next = g.rows.filter(({ id }) => id !== "r2280");
  g.adapter.setData(next);
  await g.scroll(2_277);
  return { ...g, next };
};

// ─── The harness of the soak: a server whose patches follow one another ───────
type G = Awaited<ReturnType<typeof open>>;
const paged = (count = 400, config: Parameters<typeof open>[1] = { maxPage: 20 }) =>
  open(
    Array.from({ length: count }, () => ({})),
    config,
    { live: deferredLive() },
  );
const live = (g: G) => g.grid.getSnapshot().live!;
const order = (g: G) => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const painted = (g: G): string[] => {
  const { rows, rowsStartIndex, viewport } = g.grid.getSnapshot();
  const first = Math.floor(viewport.scrollTop / ROW) - rowsStartIndex;
  return rows
    .slice(first, first + VISIBLE)
    .map((r) => `${r.rowId}=${String(g.grid.getCellValue(r.rowId, "v"))}`);
};
const insert = (g: G, id: string, pos: number): LivePatch<Item> => {
  const row: Item = { id, region: "R0", account: "A0", desk: null, n: 0, v: 0, pos };
  g.server.rows.push(row);
  return { kind: "row-insert", rowId: id, row, index: order(g).indexOf(row) };
};
const remove = (g: G, id: string): LivePatch<Item> => {
  const index = order(g).findIndex((r) => r.id === id);
  const row = order(g)[index]!;
  g.server.rows = g.server.rows.filter((r) => r !== row);
  return { kind: "row-delete", rowId: id, row, index };
};
const set = (g: G, id: string, v: number): LivePatch<Item> => {
  const i = g.server.rows.findIndex((r) => r.id === id);
  const previousValue = g.server.rows[i]!.v;
  g.server.rows[i] = { ...g.server.rows[i]!, v };
  return { kind: "cell-update", rowId: id, field: "v", value: v, previousValue };
};
const invalidate = (g: G): void => {
  for (const o of g.server.observers) o.onInvalidate?.("changed");
};

describe("review 2, controls", () => {
  it("without the option the deleted row leaves and the rows are there", async () => {
    const g = await oneDelete({});
    expect(g.screen()).toEqual(g.screen().map(([at]) => [at, g.next[at]!.id]));
    expect(g.screen()).toHaveLength(VISIBLE);
    g.grid.destroy();
  });
  // These pass; no test of the author fails when the line they name is broken.
  it("a row-update that waits takes the newer row of a later answer (asInList)", async () => {
    const g = await paged();
    const at = g.server.rows.findIndex((r) => r.id === "r205");
    const previousRow = g.server.rows[at]!;
    const row = (g.server.rows[at] = { ...previousRow, v: 1 });
    g.server.emit([{ kind: "row-update", rowId: "r205", row, previousRow }]);
    set(g, "r205", 2);
    await g.scroll(200);
    await g.grid.applyPending();
    await g.clock.run(1_000);
    expect(g.grid.getCellValue("r205", "v")).toBe(2);
    g.grid.destroy();
  });
  it("moves that only follow stay uncounted after a failed read (join)", async () => {
    const g = await paged();
    g.grid.markStale();
    g.net.result = "error";
    void g.grid.applyPending();
    await g.clock.run(50);
    const patches = [insert(g, "a", 2.5)];
    for (let i = 3; i < 13; i += 1) {
      patches.push({ kind: "row-move", rowId: `r${i}`, fromIndex: i, toIndex: i + 1 });
    }
    g.server.emit(patches);
    await g.clock.run(1_000);
    expect(live(g).pendingCount).toBe(1);
    g.grid.destroy();
  });
  it("after a failed read of a grouped view nothing is placed by guess (giveBack)", async () => {
    const g = await paged(400, { maxPage: 10, groupBy: ["region"] });
    g.grid.toggleGroup(g.grid.getSnapshot().rows[0]!.rowId);
    await g.clock.run(1_000);
    // The size of the group stays the same, so the count of an answer does not tell.
    g.server.emit([remove(g, "r3"), insert(g, "a", 101.5)]);
    g.net.result = "error";
    void g.grid.applyPending();
    await g.clock.run(1_000);
    g.net.result = "ok";
    expect(live(g).pendingCount).toBe(2);
    await g.scroll(100);
    // One newer list was read: nothing is left to place, and the mark stays.
    expect(live(g)).toMatchObject({ stale: true, pendingCount: 0, reason: "marked" });
    g.grid.destroy();
  });
});

describe("review 2, defects", () => {
  it("1a one waiting delete of the in-memory adapter: a scroll shows rows, not an error", async () => {
    const g = await oneDelete({ live: deferredLive() });
    expect(g.grid.getSnapshot().queryState.kind).toBe("success");
    expect(g.screen()).toHaveLength(VISIBLE);
    g.grid.destroy();
  });
  it("1b and after applyPending the screen is the server's", async () => {
    const g = await oneDelete({ live: deferredLive() });
    const done = g.grid.applyPending();
    await g.clock.run(3_000);
    expect((await done).ok).toBe(true);
    expect(g.grid.getSnapshot().live!.stale).toBe(false);
    expect(g.screen()).toHaveLength(VISIBLE);
    g.grid.destroy();
  });
  it("1c a few changes in one push: rows that are shown are in the place they had", async () => {
    const wrong: string[] = [];
    for (let seed = 1; seed <= 60; seed += 1) {
      const rand = prng(seed);
      const int = (n: number): number => Math.floor(rand() * n);
      const g = await inMemory(
        600,
        { live: deferredLive(), blockCache: { blockSize: 20 } },
        seed % 2 === 0,
      );
      const near = 200 + int(380);
      const next = [...g.rows];
      for (let left = 1 + int(3); left > 0; left -= 1) {
        const at = near + int(14);
        const between = (i: number): number => (next[i - 1]!.n + next[i]!.n) / 2;
        const kind = rand();
        if (kind < 0.4) next.splice(at, 0, { id: `x${left}`, n: between(at) });
        else {
          const [row] = next.splice(at, 1) as [R];
          const to = near + int(14);
          if (kind > 0.8) next.splice(to, 0, { ...row, n: between(to) });
        }
      }
      g.adapter.setData(next);
      await g.scroll(near - 3);
      const bad = g.screen().filter(([at, id]) => g.rows[at]!.id !== id);
      if (g.newerLists.length === 0 && (bad.length > 0 || g.screen().length === 0)) {
        wrong.push(`seed ${seed}: ${bad.slice(0, 3).join(" ") || "no rows"}`);
      }
      g.grid.destroy();
    }
    expect(wrong).toEqual([]);
  });
  it("2 one insert at the top of 8000 rows is one pending change", async () => {
    const g = await inMemory(8_000, { live: deferredLive() });
    g.adapter.setData([{ id: "new", n: -1 }, ...g.rows]);
    expect(g.grid.getSnapshot().live!.pendingCount).toBe(1);
    g.grid.destroy();
  });

  it("3a an invalidate in the frame after an apply waits", async () => {
    const g = await paged();
    await g.scroll(100);
    g.server.emit([insert(g, "a", -1)]);
    expect((await g.grid.applyPending()).ok).toBe(true);
    const before = painted(g);
    insert(g, "b", 104.5);
    set(g, "r104", 7);
    invalidate(g);
    await g.clock.run(3_000);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });
  it("3b a change after applyPending has resolved, while blocks are read again, waits", async () => {
    const g = await paged();
    await g.scroll(100);
    g.server.emit([insert(g, "a", -1)]);
    expect((await g.grid.applyPending()).ok).toBe(true);
    g.net.late = true; // the answer is read when it is sent
    await g.clock.run(60);
    const before = painted(g);
    insert(g, "b", 104.5);
    set(g, "r104", 7);
    invalidate(g);
    await g.clock.run(3_000);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });

  it("4 a row that a torn applyPending lost: the list is marked", async () => {
    const g = await paged(400, { maxPage: 10 });
    await g.scroll(100);
    g.grid.markStale();
    const delays = [50, 300]; // rows 100-109 before the delete, 110-119 after it
    Object.defineProperty(g.net, "ms", { get: () => delays.shift() ?? 100 });
    g.net.late = true;
    const done = g.grid.applyPending();
    await g.clock.run(150);
    remove(g, "r103"); // the adapter does not tell
    await g.clock.run(5_000);
    expect((await done).ok).toBe(true);
    const ids = painted(g).map((text) => text.split("=")[0]);
    expect(ids.includes("r110") || live(g).stale).toBe(true);
    g.grid.destroy();
  });

  it("5 apply mode goes on after a failed read, once everything was read again", async () => {
    const g = await paged(100);
    g.grid.markStale();
    g.net.result = "error";
    g.grid.setLiveMode("apply");
    await g.clock.run(3_000);
    g.net.result = "ok";
    invalidate(g);
    await g.clock.run(3_000);
    g.server.emit([set(g, "r2", 6)]);
    await g.clock.run(3_000);
    expect(live(g).stale).toBe(false);
    expect(g.grid.getCellValue("r2", "v")).toBe(6);
    g.grid.destroy();
  });
  it("6 stop and start: the mark stays when the rows could not be read", async () => {
    const g = await paged(100);
    g.server.emit([set(g, "r1", 5), remove(g, "r3")]);
    g.grid.stop();
    g.net.result = "error";
    g.grid.start();
    await g.clock.run(3_000);
    expect(painted(g).slice(0, 4)).toEqual(["r0=0", "r1=0", "r2=0", "r3=0"]);
    expect(live(g).stale).toBe(true);
    g.grid.destroy();
  });
  it("7 a value between two changes of a cell is not shown as the old one", async () => {
    const g = await paged();
    const first = set(g, "r205", 1);
    const at = g.server.rows.findIndex((r) => r.id === "r205");
    const previousRow = g.server.rows[at]!;
    const row = (g.server.rows[at] = { ...previousRow, n: 999 });
    g.server.emit([first]);
    g.server.emit([{ kind: "row-update", rowId: "r205", row, previousRow }]);
    g.server.emit([set(g, "r205", 2)]);
    await g.scroll(200);
    expect(g.grid.getCellValue("r205", "v")).toBe(0);
    g.grid.destroy();
  });
});
