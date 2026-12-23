/**
 * Deferred live mode over the in-memory adapter, around an apply, and after failures (second review):
 * T-LV-28 to T-LV-33.
 */
import { describe, expect, it } from "vitest";
import { Clock, open, prng, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { scopedSelection } from "../selection/selection-store";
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

describe("deferred live mode: controls", () => {
  it("T-LV-28 without the option the deleted row leaves and the rows are there", async () => {
    const g = await oneDelete({});
    expect(g.screen()).toEqual(g.screen().map(([at]) => [at, g.next[at]!.id]));
    expect(g.screen()).toHaveLength(VISIBLE);
    g.grid.destroy();
  });
  // These pass; no test of the author fails when the line they name is broken.
  it("T-LV-32 a row-update that waits takes the newer row of a later answer (asInList)", async () => {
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
  it("T-LV-31 after a failed read of a grouped view nothing is placed by guess (giveBack)", async () => {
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

describe("deferred live mode: adapters, applies and failures", () => {
  it("T-LV-28 one waiting delete of the in-memory adapter: a scroll shows rows, not an error", async () => {
    const g = await oneDelete({ live: deferredLive() });
    expect(g.grid.getSnapshot().queryState.kind).toBe("success");
    expect(g.screen()).toHaveLength(VISIBLE);
    g.grid.destroy();
  });
  it("T-LV-28 and after applyPending the screen is the server's", async () => {
    const g = await oneDelete({ live: deferredLive() });
    const done = g.grid.applyPending();
    await g.clock.run(3_000);
    expect((await done).ok).toBe(true);
    expect(g.grid.getSnapshot().live!.stale).toBe(false);
    expect(g.screen()).toHaveLength(VISIBLE);
    g.grid.destroy();
  });
  it("T-LV-28 a few changes in one push: rows that are shown are in the place they had", async () => {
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
  it("T-LV-28 one insert at the top of 8000 rows is one pending change", async () => {
    const g = await inMemory(8_000, { live: deferredLive() });
    g.adapter.setData([{ id: "new", n: -1 }, ...g.rows]);
    expect(g.grid.getSnapshot().live!.pendingCount).toBe(1);
    g.grid.destroy();
  });

  it("T-LV-29 an invalidate in the frame after an apply waits", async () => {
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
  it("T-LV-29 a change after applyPending has resolved, while blocks are read again, waits", async () => {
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

  it("T-LV-30 a row that a torn applyPending lost: the list is marked", async () => {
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

  it("T-LV-31 apply mode goes on after a failed read, once everything was read again", async () => {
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
  it("T-LV-31 stop and start: the mark stays when the rows could not be read", async () => {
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
  it("T-LV-32 a value between two changes of a cell is not shown as the old one", async () => {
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

  it("T-LV-30 a row that two pages of a refresh have, without a count: it is read again", async () => {
    const g = await paged(400, { maxPage: 10, count: "none" });
    for (let top = 10; top <= 60; top += 10) await g.scroll(top);
    const delays = [50, 300];
    Object.defineProperty(g.net, "ms", { get: () => delays.shift() ?? 100 });
    g.net.late = true;
    g.grid.markStale();
    void g.grid.applyPending();
    await g.clock.run(150);
    insert(g, "new", -1); // the adapter does not tell
    await g.clock.run(5_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-31 a newer list that fails in part does not land in part", async () => {
    const g = await paged(400, { maxPage: 10 });
    invalidate(g);
    for (let i = 0; i < 400; i += 1) set(g, `r${i}`, 9);
    let asked = 0;
    // One of the pages fails: rows of two states of the server must not be on screen together.
    Object.defineProperty(g.net, "result", {
      get: () => ((asked += 1) === 2 ? "error" : "ok"),
    });
    await g.scroll(36);
    const values = new Set(
      painted(g)
        .filter((text) => !text.includes("#"))
        .map((text) => text.split("=")[1]),
    );
    expect(values.size).toBeLessThan(2);
    expect(live(g).stale).toBe(true);
    // Nothing loads for ever: the blank rows offer a retry, also those of the pages that came.
    const { rows, queryState } = g.grid.getSnapshot();
    expect(rows.some((row) => row.kind === "placeholder" && row.state === "loading")).toBe(false);
    expect(queryState).toMatchObject({ blockError: { kind: "network" } });
    void g.grid.applyPending();
    await g.clock.run(2_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-31 a sort that fails keeps the mark and what waits", async () => {
    const g = await paged(100);
    g.server.emit([set(g, "r1", 5), remove(g, "r3")]);
    g.net.result = "error";
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(2_000);
    expect(live(g)).toMatchObject({ stale: true, pendingCount: 2 });
    g.net.result = "ok";
    g.grid.retry();
    await g.clock.run(2_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  /** What `InMemoryAdapter` sent before the contract: old and new places, and shifts as moves. */
  const oldStyle = (before: readonly R[], after: readonly R[]): LivePatch<R>[] => {
    const places = new Map(after.map((row, i) => [row.id, i]));
    const patches: LivePatch<R>[] = [];
    before.forEach((row, index) => {
      if (!places.has(row.id)) patches.push({ kind: "row-delete", rowId: row.id, row, index });
    });
    before.forEach((row, fromIndex) => {
      const toIndex = places.get(row.id);
      if (toIndex !== undefined && toIndex !== fromIndex)
        patches.push({ kind: "row-move", rowId: row.id, fromIndex, toIndex });
    });
    return patches;
  };
  for (const how of ["scroll", "apply", "refresh"] as const) {
    it(`T-LV-33 patches that contradict each other: ${how} leads to the rows of the server`, async () => {
      const g = await inMemory(3_000, { live: deferredLive() });
      const warnings: string[] = [];
      g.grid.diagnostics.subscribeWarnings((w) => warnings.push(w.kind));
      const observers: { onPatches?: (patches: readonly LivePatch<R>[]) => void }[] = [];
      const quiet = new InMemoryAdapter<R>({
        rows: g.rows,
        columns: [{ id: "n", field: "n", type: "number" }],
        getRowId: (r) => r.id,
      });
      const { subscribe: _, ...rest } = quiet;
      g.grid.setAdapter({
        ...rest,
        capabilities: quiet.capabilities,
        columns: quiet.columns,
        getRows: (query, ctx) => quiet.getRows(query, ctx),
        subscribe: (observer) => {
          observers.push(observer as never);
          return () => {};
        },
      });
      await g.clock.run(1_000);
      const next = g.rows.filter(({ id }) => id !== "r280");
      quiet.setData(next);
      for (const o of observers) o.onPatches?.(oldStyle(g.rows, next));
      expect(warnings).toContain("contradicting-patches");
      if (how === "scroll") await g.scroll(2_277);
      else {
        await g.scroll(270);
        if (how === "apply") void g.grid.applyPending();
        else g.grid.refresh();
        await g.clock.run(3_000);
        expect(g.grid.getSnapshot().live!.stale).toBe(false);
        expect(g.screen().map(([, id]) => id)).toEqual(g.screen().map(([at]) => next[at]!.id));
      }
      expect(g.grid.getSnapshot().queryState.kind).toBe("success");
      expect(g.screen()).toHaveLength(VISIBLE);
      expect(g.screen().filter(([, id]) => id.startsWith("("))).toEqual([]);
      g.grid.destroy();
    });
  }

  it("T-LV-35 an apply while pages wait for each other does not bring an old value back", async () => {
    const g = await paged(400, { maxPage: 10 });
    await g.scroll(40);
    await g.scroll(0);
    g.grid.refresh(); // leaves rows 40 to 69 to be read again
    await g.clock.run(1_000);
    g.server.emit([set(g, "r45", 1)]);
    const delays = [40, 300, 300, 300];
    Object.defineProperty(g.net, "ms", { get: () => delays.shift() ?? 100 });
    g.grid.setViewport({ scrollTop: 40 * ROW });
    await g.clock.run(150); // one page has been answered and waits
    expect((await g.grid.applyPending()).ok).toBe(true);
    await g.clock.run(2_000);
    expect(g.grid.getCellValue("r45", "v")).toBe(1);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-29 near the end of a list that grows nothing appears by itself after an apply", async () => {
    const g = await paged(200, { maxPage: 20, count: "none" });
    await g.scroll(20);
    g.server.emit([insert(g, "a", -1)]);
    expect((await g.grid.applyPending()).ok).toBe(true);
    const before = painted(g);
    insert(g, "b", 22.5);
    invalidate(g);
    await g.clock.run(3_000);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });

  it("T-LV-29 the last row of a list that grew by an apply is not a blank place", async () => {
    // 401 rows after the apply: the last one is in the block before the one of its number.
    const g = await paged(400, { maxPage: 20 });
    await g.scroll(388);
    g.server.emit([insert(g, "a", 350.5)]);
    expect((await g.grid.applyPending()).ok).toBe(true);
    const before = painted(g);
    expect(before.at(-1)).toContain("r399");
    insert(g, "b", 395.5);
    invalidate(g);
    await g.clock.run(3_000);
    expect(painted(g)).toEqual(before);
    expect(live(g).stale).toBe(true);
    g.grid.destroy();
  });

  it("T-LV-39 a page that is asked for again, and is cut short then, is completed", async () => {
    const g = await paged(100, { maxPage: 20, pagination: "cursor" });
    let asked = 0;
    Object.defineProperty(g.net, "result", {
      get: () => ((asked += 1) === 2 ? "short" : "ok"),
    });
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(50);
    g.server.emit([insert(g, "b", 0.5)]); // crosses the first answer: it is asked for again
    await g.clock.run(3_000);
    expect(asked).toBeGreaterThan(2);
    const shown = painted(g).map((text) => text.split("=")[0]);
    expect(shown.slice(0, 3)).toEqual(["r0", "b", "r1"]); // a new list, with what is there now
    expect(shown).toHaveLength(VISIBLE);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-40 a row that moves to a place that is not loaded, and back, is not lost", async () => {
    const g = await paged(400, { maxPage: 20 });
    const move = (id: string, pos: number): LivePatch<Item> => {
      const row = g.server.rows.find((r) => r.id === id)!;
      const place = (): number => [...g.server.rows].sort((a, b) => a.pos - b.pos).indexOf(row);
      const fromIndex = place();
      row.pos = pos;
      return { kind: "row-move", rowId: id, fromIndex, toIndex: place() };
    };
    g.server.emit([move("r3", 300.5)]);
    g.server.emit([move("r3", 5.5)]);
    void g.grid.applyPending();
    await g.clock.run(2_000);
    expect(live(g).stale).toBe(false);
    expect(
      painted(g)
        .map((text) => text.split("=")[0])
        .slice(0, 7),
    ).toEqual(["r0", "r1", "r2", "r4", "r5", "r3", "r6"]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-41 the pages that confirm an apply land together, or no row changes", async () => {
    const g = await paged(400, { maxPage: 20 });
    await g.scroll(388);
    g.server.emit([insert(g, "a", 350.5)]);
    const delays = [40, 300, 300, 300];
    Object.defineProperty(g.net, "ms", { get: () => delays.shift() ?? 100 });
    g.net.late = true; // the server reads its rows when it answers
    void g.grid.applyPending();
    await g.clock.run(20); // the pages are on their way
    const before = painted(g);
    expect(before.at(-1)).toContain("r399");
    await g.clock.run(100); // the first one was read before the next change
    insert(g, "b", 395.5);
    invalidate(g);
    await g.clock.run(3_000);
    expect(painted(g)).toEqual(before);
    g.grid.destroy();
  });

  it("T-LV-35 the view stays when the first row on screen is the one that moves", async () => {
    const g = await paged();
    await g.scroll(100);
    const before = painted(g);
    const row = order(g)[100]!;
    row.pos = 160.5;
    g.server.emit([{ kind: "row-move", rowId: "r100", fromIndex: 100, toIndex: 160 }]);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(painted(g)).toEqual(["r99=0", ...before.slice(1)]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-LV-33 an apply reads again after a failure, and clears the error", async () => {
    const g = await paged(400);
    g.net.result = "error";
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(1_000);
    expect(g.grid.getSnapshot().queryState).toMatchObject({ blockError: { kind: "network" } });
    g.net.result = "ok";
    const done = g.grid.applyPending();
    await g.clock.run(1_000);
    expect((await done).ok).toBe(true);
    expect(g.grid.getSnapshot().queryState.kind).toBe("success");
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("deferred live mode: a row that comes back", () => {
  it("T-LV-46 a row that is deleted, inserted again and changed: its old place has its old value", async () => {
    const g = await paged(400, { maxPage: 20 });
    g.server.emit([remove(g, "r205")]);
    const back = insert(g, "r205", 390.5) as LivePatch<Item> & { row: Item };
    g.server.emit([back]);
    g.server.emit([set(g, "r205", 10)]);
    await g.scroll(200);
    expect(painted(g)).toContain("r205=0");
    void g.grid.applyPending();
    await g.clock.run(2_000);
    await g.scroll(385);
    expect(painted(g)).toContain("r205=10");
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("T-LV-49 a patch that cannot be a step from the list on screen", () => {
  const wrong: Record<string, (g: G) => LivePatch<Item>> = {
    "a delete at the place of another row": (g) => ({ ...remove(g, "r5"), index: 9 }) as never,
    "a move from the place of another row": (g) => {
      const row = g.server.rows.find((r) => r.id === "r5")!;
      row.pos = 2.5;
      return { kind: "row-move", rowId: "r5", fromIndex: 8, toIndex: 3 };
    },
    "an insert of a row that is there": (g) => {
      const row = g.server.rows.find((r) => r.id === "r5")!;
      row.pos = 2.5;
      return { kind: "row-insert", rowId: "r5", row, index: 3 };
    },
    "an insert past the end": (g) => ({ ...insert(g, "new", 2.5), index: 900 }) as never,
  };
  for (const [name, patch] of Object.entries(wrong)) {
    it(`${name}: the rows are read again at the apply`, async () => {
      const g = await paged(100);
      const before = painted(g);
      g.server.emit([patch(g)]);
      await g.clock.run(1_000);
      expect(painted(g)).toEqual(before);
      const asked = g.log.length;
      void g.grid.applyPending();
      await g.clock.run(2_000);
      expect(g.log[asked]?.reason?.kind).toBe("apply-pending");
      expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
      expect(g.problems()).toEqual([]);
      g.grid.destroy();
    });
  }
});

describe("T-LV-50 rules of the deferred live mode that have a test of their own", () => {
  it("the view does not follow its first row to another loaded place", async () => {
    const g = await paged(400, { maxPage: 40 });
    await g.scroll(50);
    const row = g.server.rows.find((r) => r.id === "r50")!;
    row.pos = 60.5;
    g.server.emit([{ kind: "row-move", rowId: "r50", fromIndex: 50, toIndex: 60 }]);
    expect((await g.grid.applyPending()).ok).toBe(true);
    await g.clock.run(1_000);
    // r51 stays where it was on screen: the view does not go to r50.
    expect(painted(g).slice(0, 2)).toEqual(["r49=0", "r51=0"]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("a row that changed and then went has its old value in the list on screen", async () => {
    const g = await paged(400, { maxPage: 20 });
    g.server.emit([set(g, "r205", 5)]);
    g.server.emit([remove(g, "r205")]);
    await g.scroll(200);
    expect(painted(g)).toContain("r205=0");
    g.grid.destroy();
  });

  it("the answer of a page that the user scrolled away from says nothing", async () => {
    const g = await paged(1_000, { maxPage: 20 });
    g.net.honours = false;
    g.server.rows = g.server.rows.filter((r) => r.id !== "r3"); // nobody told
    g.grid.setViewport({ scrollTop: 600 * ROW });
    await g.clock.run(50);
    g.grid.setViewport({ scrollTop: 0 });
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    g.grid.destroy();
  });

  it("an invalidate of before the first request of a new query is not in doubt after its answer", async () => {
    const g = await paged(100);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    invalidate(g);
    await g.clock.run(1_000);
    expect(live(g)).toMatchObject({ stale: false, pendingCount: 0 });
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("a request after an adapter swap does not carry the reason of before it", async () => {
    const g = await paged(400, { maxPage: 20 });
    const sent = g.log.length;
    g.grid.refresh();
    g.grid.setAdapter(g.connect(g.server));
    await g.clock.run(1_000);
    const kinds = g.log.slice(sent).map((r) => r.reason?.kind);
    expect(kinds.length).toBeGreaterThan(1);
    expect(kinds).not.toContain("refresh");
    g.grid.destroy();
  });

  it("an apply reads the rows again when a page told of other pinned totals", async () => {
    const clock = new Clock();
    let rows = Array.from({ length: 2_000 }, (_, i) => ({ id: `r${i}`, n: 1 }));
    const adapter = new InMemoryAdapter({
      rows,
      columns: [{ id: "n", field: "n", type: "number" }],
      getRowId: (r: { id: string }) => r.id,
    });
    const getRows = adapter.getRows.bind(adapter);
    adapter.getRows = async (query, c) => {
      const answer = await getRows(query, c);
      const n = rows.reduce((sum, r) => sum + r.n, 0);
      return answer.ok
        ? { ...answer, value: { ...answer.value, pinnedBottom: [{ id: "sum", n }] } }
        : answer;
    };
    const grid = createGrid({
      adapter,
      getRowId: (r: { id: string }) => r.id,
      scheduler: clock,
      rowHeight: ROW,
      blockCache: { blockSize: 20 },
      prefetchRows: 0,
      initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
      live: deferredLive(),
    });
    await clock.run(1_000);
    const total = () => (grid.getSnapshot().pinnedBottom?.[0] as { n: number } | undefined)?.n;
    expect(total()).toBe(2_000);
    rows = rows.map((r) => (r.id === "r2" ? { ...r, n: 11 } : r));
    adapter.setData(rows);
    grid.setViewport({ scrollTop: 1_500 * ROW });
    await clock.run(1_000);
    expect(total()).toBe(2_000); // as the rows on screen
    void grid.applyPending();
    await clock.run(1_000);
    expect(total()).toBe(2_010);
    grid.destroy();
  });

  it("an apply keeps the row that has the focus, also in a block that a refresh did not read", async () => {
    const g = await paged(400, { maxPage: 20 });
    g.grid.focusCell("r5", "v");
    await g.scroll(300);
    g.grid.refresh(); // reads the rows around 300; those around r5 are older ones now
    await g.clock.run(1_000);
    g.server.emit([insert(g, "a", 305.5)]);
    void g.grid.applyPending();
    await g.clock.run(50);
    expect(g.grid.getRow("r5")).toBeDefined();
    await g.clock.run(1_000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("T-LV-51 a live value and the copies of its row (with T-BC-35)", () => {
  /** What the cells of r2 say at every publication and notice from now on, while it is on screen. */
  const watch = (g: G): (() => unknown[]) => {
    const seen = new Set<unknown>();
    const look = (): void => {
      const isShown = g.grid.getSnapshot().rows.some((r) => r.rowId === "r2" && r.kind === "data");
      if (isShown) seen.add(g.grid.getRow("r2")?.v ?? "nothing");
    };
    g.grid.subscribe(look);
    g.grid.subscribeRow("r2", look);
    look();
    return () => [...seen];
  };
  const byRegion = [{ field: "region" }] as const;
  const opened = async (grouped: boolean) => {
    const g = await paged(8, { groupBy: grouped ? ["region"] : [] });
    if (grouped) g.grid.toggleGroup(g.grid.getSnapshot().rows[0]!.rowId);
    await g.clock.run(1_000);
    return g;
  };

  it("an open group: it waits, and every copy has it once it is applied", async () => {
    const g = await opened(true);
    const waits = watch(g);
    g.server.emit([set(g, "r2", 7)]);
    await g.clock.run(1_000);
    expect(waits()).toEqual([0]);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(waits()).toEqual([0, 7]);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("rows held on screen while a view loads: a value that comes then waits as well", async () => {
    for (const how of ["group", "refresh"] as const) {
      const g = await opened(false);
      if (how === "group") g.grid.setGroupBy(byRegion);
      else g.grid.refresh({ mode: "reset" });
      await g.clock.run(5);
      const waits = watch(g);
      g.server.emit([set(g, "r2", 7)]);
      await g.clock.run(40); // the answer takes longer
      expect(g.grid.getSnapshot().queryState.kind, how).toBe("refreshing");
      expect(waits(), how).toEqual([0]);
      g.grid.destroy();
    }
  });

  it("in place: the list and the rows kept for an undone sort have the applied value", async () => {
    const g = await opened(false);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(1_000);
    g.server.emit([set(g, "r2", 7)]);
    expect((await g.grid.applyPending()).ok).toBe(true);
    expect(g.grid.getRow("r2")?.v).toBe(7);
    const seen = watch(g);
    g.grid.setSort([]);
    await g.clock.run(1_000);
    expect(seen()).toEqual([7]);
    g.grid.destroy();
  });

  it("in `apply` mode a value reaches the rows held on screen at once", async () => {
    const g = await opened(false);
    g.grid.setLiveMode("apply");
    g.grid.setGroupBy(byRegion);
    await g.clock.run(5);
    g.server.emit([set(g, "r2", 7)]);
    await g.clock.run(40);
    expect(g.grid.getSnapshot().queryState.kind).toBe("refreshing");
    expect(g.grid.getRow("r2")?.v).toBe(7);
    g.grid.destroy();
  });
});

describe("T-LV-53 an apply that takes every row on screen away, while an invalidate waits", () => {
  for (const count of ["exact", "none"] as const) {
    const empty = async (untold: boolean) => {
      const g = await paged(2, { count });
      if (untold) insert(g, "untold", -1); // at the top: the deletes are at places after it
      const patches = [remove(g, "r1"), remove(g, "r0")];
      g.server.emit([patches[0]!]);
      g.server.emit([patches[1]!]);
      void g.grid.applyPending();
      insert(g, "later", 5);
      invalidate(g);
      await g.clock.run(3_000);
      return g;
    };

    it(`count ${count}: a list that is known to be empty stays empty until the next apply`, async () => {
      const g = await empty(false);
      expect(painted(g)).toEqual([]);
      expect(live(g).stale).toBe(true);
      void g.grid.applyPending();
      await g.clock.run(1_000);
      expect(painted(g)).toEqual(["later=0"]);
      expect(live(g).stale).toBe(false);
      g.grid.destroy();
    });

    it(`count ${count}: a row that the grid knows of and has not loaded is read, as a newer list`, async () => {
      const g = await empty(true);
      expect(painted(g)).toEqual(["untold=0", "later=0"]);
      expect(live(g).stale).toBe(true);
      void g.grid.applyPending();
      await g.clock.run(1_000);
      expect(live(g).stale).toBe(false);
      expect(g.problems()).toEqual([]);
      g.grid.destroy();
    });
  }
});

describe("T-LV-54 a row that waits to move, told while an apply reads the rows again", () => {
  for (const pagination of ["offset", "cursor"] as const) {
    it(`${pagination}: it has the value that this apply brings, not the one of the list before`, async () => {
      const g = await paged(100, { pagination });
      const move = (id: string, pos: number): LivePatch<Item> => {
        const row = g.server.rows.find((r) => r.id === id)!;
        const place = (): number =>
          [...g.server.rows].sort((a, b) => a.pos - b.pos).findIndex((r) => r.id === id);
        const fromIndex = place();
        row.pos = pos;
        return { kind: "row-move", rowId: id, fromIndex, toIndex: place() };
      };
      // A row that moves twice makes the apply read the rows again.
      g.server.emit([set(g, "r5", 3)]);
      g.server.emit([move("r9", 30.5)]);
      g.server.emit([move("r9", 8.5)]);
      void g.grid.applyPending();
      await g.clock.run(50);
      g.server.emit([move("r5", 60.5)]);
      await g.clock.run(2_000);
      const r5 = painted(g).find((text) => text.startsWith("r5="));
      expect(r5 ?? "r5=3").toBe("r5=3");
      for (let i = 0; i < 2 && live(g).stale; i += 1) {
        void g.grid.applyPending();
        await g.clock.run(2_000);
      }
      expect(live(g).stale).toBe(false);
      expect(g.problems()).toEqual([]);
      g.grid.destroy();
    });
  }
});

describe("T-LV-58 without a count: an invalidate while the pages of an apply are on their way", () => {
  it("no row changes by itself: the newer page is not taken", async () => {
    const g = await paged(200, { maxPage: 20, count: "none" });
    await g.scroll(20);
    g.server.emit([insert(g, "a", 10.5)]);
    g.net.late = true; // the server reads its rows when it answers
    void g.grid.applyPending();
    await g.clock.run(50); // the pages that confirm it are on their way
    const before = painted(g);
    insert(g, "b", 22.5);
    set(g, "r24", 9);
    invalidate(g);
    await g.clock.run(3_000);
    expect(painted(g)).toEqual(before);
    expect(live(g).stale).toBe(true);
    void g.grid.applyPending();
    await g.clock.run(1_000);
    expect(live(g).stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("T-LV-59 rules that a deliberate break did not touch before", () => {
  it("without the option a page that fails leaves the other pages of a refresh alone", async () => {
    const g = await open(
      Array.from({ length: 400 }, () => ({})),
      { maxPage: 10 },
    );
    for (let i = 0; i < 400; i += 1) set(g, `r${i}`, 9);
    let asked = 0;
    Object.defineProperty(g.net, "result", { get: () => ((asked += 1) === 2 ? "error" : "ok") });
    g.grid.refresh();
    await g.clock.run(1_000);
    const values = painted(g).map((text) => text.split("=")[1]);
    expect(new Set(values)).toEqual(new Set(["0", "9"]));
    expect(g.grid.getSnapshot().queryState).toMatchObject({ blockError: { kind: "network" } });
    g.grid.destroy();
  });

  for (const how of ["applyPending", "refresh"] as const) {
    it(`a ticked row that went and came back stays ticked (${how})`, async () => {
      const g = await open(
        Array.from({ length: 100 }, () => ({})),
        { maxPage: 20 },
        { live: deferredLive(), selection: scopedSelection() },
      );
      g.grid.selectRows(["r1", "r2"]);
      g.server.emit([remove(g, "r1")]);
      g.server.emit([insert(g, "r1", 4.5)]);
      g.server.emit([remove(g, "r2")]);
      void g.grid[how]();
      await g.clock.run(1_000);
      expect([...g.grid.getSelection().include.keys()]).toEqual(["r1"]);
      expect(live(g).stale).toBe(false);
      expect(g.problems()).toEqual([]);
      g.grid.destroy();
    });
  }
});
