/**
 * Review of the rule for live changes in grouped views (ADR-0003, council v2-budgets r9 Y1): what is on
 * screen once everything has landed is what the server has, whatever came in which order.
 */
import { describe, expect, it } from "vitest";
import { Clock, open, type Item, type Req } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { createDefaultScheduler, type Scheduler } from "../grid/scheduler";
import { encodePathKey } from "../group-tree/path-key";
import { scopedSelection } from "../selection/selection-store";
import { toggleGroupSelection } from "../selection/group-selection";
import { blockExport } from "../export/block-export";
import { interactionOf } from "../interaction/open-row";
import { trackOpenRow } from "../interaction/track-open-row";
import { deferredLive } from "./deferred-live";
import type { LivePatch } from "./patch";

type Grid = Awaited<ReturnType<typeof open>>;
const items = (n = 12) =>
  Array.from({ length: n }, (_, i) => ({ region: `R${i % 3}`, account: `A${i % 2}` }));
const listReads = (log: readonly Req[]) => log.filter(({ path }) => path === "");

/** Three groups; the first `count` are open. */
const opened = async (count: number, options: Parameters<typeof open>[2] = {}) => {
  const g = await open(items(), { groupBy: ["region"] }, options);
  for (const id of g.shown().slice(0, count)) g.grid.toggleGroup(id);
  await g.clock.run(3_000);
  g.log.length = 0;
  return g;
};
const write = (g: Grid, id: string, next: Partial<Item>) => {
  const row = g.server.rows.find((r) => r.id === id)!;
  const now = { ...row, ...next };
  g.server.rows = g.server.rows.map((r) => (r === row ? now : r));
  return { row: now, previousRow: row };
};
const rowUpdate = (g: Grid, id: string, next: Partial<Item>): LivePatch<Item> => ({
  kind: "row-update",
  rowId: id,
  ...write(g, id, next),
});
const cellUpdate = (g: Grid, id: string, field: "region" | "n" | "v", value: unknown) => {
  const { previousRow } = write(g, id, { [field]: value });
  return {
    kind: "cell-update",
    rowId: id,
    field,
    value,
    previousValue: previousRow[field],
  } as const;
};
const counts = (g: Grid) =>
  g.grid
    .getSnapshot()
    .rows.flatMap((r) =>
      r.kind === "group" ? [`${String(r.group.key)}:${r.group.rowCount}`] : [],
    );

describe("T-RV-1 two changes of one row in one frame, for a row that is not loaded", () => {
  // The queue keeps the last `row-update` of a row, with its own `previousRow`: the first change is gone.
  it("control: one change of the group is read", async () => {
    const g = await opened(0);
    g.server.emit([rowUpdate(g, "r0", { region: "R1" })]);
    await g.clock.run(10_000);
    expect(counts(g)).toEqual(["R0:3", "R1:5", "R2:4"]);
  });
  it("a row-update of the group, then one of a value: the groups are read", async () => {
    const g = await opened(0);
    g.server.emit([rowUpdate(g, "r0", { region: "R1" }), rowUpdate(g, "r0", { v: 5 })]);
    await g.clock.run(10_000);
    expect(counts(g)).toEqual(["R0:3", "R1:5", "R2:4"]);
  });
  it("a cell-update of the group, then a row-update of a value: the groups are read", async () => {
    const g = await opened(0);
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    g.server.emit([rowUpdate(g, "r0", { v: 5 })]);
    await g.clock.run(10_000);
    expect(counts(g)).toEqual(["R0:3", "R1:5", "R2:4"]);
  });
  it("the same for a loaded row holds: the grid compares with what it has", async () => {
    const g = await opened(1);
    g.server.emit([rowUpdate(g, "r0", { region: "R1" }), rowUpdate(g, "r0", { v: 5 })]);
    await g.clock.run(10_000);
    expect(g.problems()).toEqual([]);
  });
});

/** Timers that fire a little before their time by `now()`, as those of Node and Firefox may. */
class EarlyClock extends Clock {
  early = 0;
  override scheduleAfter = (ms: number, run: () => void): (() => void) => {
    const base = this as unknown as { add(ms: number, run: () => void): () => void };
    return base.add(Math.max(0, ms - this.early), run);
  };
}

describe("T-RV-2 the timer of the last read", () => {
  it("a timer that fires 0.5 ms early does not lose the last read", async () => {
    const early = new EarlyClock();
    const g = await opened(2);
    // The same grid on a clock whose timers are early.
    const grid = createGrid<Item>({
      adapter: g.connect(g.server),
      getRowId: (r) => r.id,
      scheduler: early,
      rowHeight: 32,
      initialViewport: { containerHeight: 640, rowHeight: 32 },
      initialState: g.grid.getState(),
    });
    const both = async (ms: number) => {
      for (let i = 0; i < ms / 20; i += 1) {
        await early.run(20);
        await g.clock.run(20);
      }
    };
    await both(3_000);
    early.early = 0.5;
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await both(300);
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await both(10_000);
    const shown = grid
      .getSnapshot()
      .rows.flatMap((r) =>
        r.kind === "group" ? [`${String(r.group.key)}:${r.group.rowCount}`] : [],
      );
    expect(shown).toEqual(["R0:3", "R1:4", "R2:5"]);
  });

  it("the default scheduler on the real clock: the last read comes, 40 grids of 40", async () => {
    const real: Scheduler = createDefaultScheduler();
    const run = async (): Promise<boolean> => {
      let rows = items().map((r, i) => ({ id: `r${i}`, ...r }));
      const { InMemoryAdapter } = await import("../in-memory-adapter/in-memory-adapter");
      type Row = (typeof rows)[number];
      const inner = new InMemoryAdapter<Row>({
        rows,
        columns: [{ id: "region", field: "region", type: "string" }],
        getRowId: (r: Row) => r.id,
      });
      let say: ((p: readonly LivePatch<Row>[]) => void) | undefined;
      let reads = 0;
      const grid = createGrid<Row>({
        adapter: {
          capabilities: inner.capabilities,
          columns: inner.columns,
          getRows: (q, c) => {
            reads += 1;
            return inner.getRows(q, c);
          },
          subscribe: (o) => {
            say = o.onPatches;
            return () => {};
          },
        },
        getRowId: (r) => r.id,
        scheduler: real,
        initialViewport: { containerHeight: 640, rowHeight: 32 },
        initialState: { ...emptyState, groupBy: [{ field: "region" }] } as never,
      });
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const move = (id: string, region: string): void => {
        const row = rows.find((r) => r.id === id)!;
        rows = rows.map((r) => (r === row ? { ...r, region } : r));
        inner.setData(rows);
        say?.([
          {
            kind: "cell-update",
            rowId: id,
            field: "region",
            value: region,
            previousValue: row.region,
          },
        ]);
      };
      await wait(100);
      move("r0", "R1");
      await wait(100);
      const before = reads;
      move("r1", "R2");
      await wait(1_600);
      const isRead = reads > before;
      grid.destroy();
      return isRead;
    };
    const results = await Promise.all(Array.from({ length: 40 }, run));
    expect(results.filter((isRead) => !isRead)).toHaveLength(0);
  }, 20_000);
});
const emptyState = {
  version: 3,
  columns: { order: [], widths: {}, hidden: [], pinned: {} },
  expandedGroups: [],
  expandedDetail: [],
  selection: { kind: "explicit", rowIds: [] },
};

describe("T-RV-3 a `group-update` and an older answer for the groups", () => {
  // The adapter does what ADR-0003 asks: a value that no field explains, and the group row with it.
  const pathKey = encodePathKey([{ field: "region", value: "R0" }]);
  for (const answer of ["before", "after"] as const) {
    it(`the answer was read ${answer} the change: the group row has the new value`, async () => {
      const g = await opened(1);
      g.net.ms = 200;
      g.net.late = answer === "after";
      g.grid.refresh();
      await g.clock.run(50);
      // Another user adds a row that the server counts; it tells the group, as the rule says.
      g.server.rows = [...g.server.rows, { ...g.server.rows[0]!, id: "new", pos: 99 }];
      g.server.emit([{ kind: "group-update", pathKey, rowCount: 5 }]);
      await g.clock.run(20);
      expect(counts(g)[0]).toBe("R0:5");
      await g.clock.run(10_000);
      expect(counts(g)[0]).toBe("R0:5");
    });
  }
});

describe("T-RV-3b a value and the `group-update` for it, while an older list is on its way", () => {
  it("the group row keeps what the server said", async () => {
    const g = await opened(1);
    g.net.ms = 200;
    // A change of another row has the groups read.
    g.server.emit([cellUpdate(g, "r4", "region", "R2")]);
    await g.clock.run(50);
    expect(listReads(g.log)).toHaveLength(1);
    // Then a value that the view does not name, with the group row that it changed, as ADR-0003 asks.
    const value = cellUpdate(g, "r0", "v", 9);
    const pathKey = encodePathKey([{ field: "region", value: "R0" }]);
    g.server.emit([value, { kind: "group-update", pathKey, aggregates: { last: 9 } }]);
    await g.clock.run(20);
    const last = () => {
      const row = g.grid.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === "R0");
      return row?.kind === "group" ? row.group.aggregations["last"] : undefined;
    };
    expect(last()).toBe(9);
    const before = listReads(g.log).length;
    await g.clock.run(10_000);
    // Either it is kept, or the groups were read again after it.
    expect(last() !== undefined || listReads(g.log).length > before).toBe(true);
  });
});

describe("T-RV-4 a flood that overflows the patch queue", () => {
  it("reads at most once a second as well", async () => {
    const g = await opened(1, { patchQueue: { maxQueueSize: 100 } });
    g.net.ms = 20;
    const start = g.clock.t;
    let v = 0;
    while (g.clock.t < start + 4_000) {
      const patches: LivePatch<Item>[] = [];
      for (let i = 0; i < 120; i += 1) patches.push(cellUpdate(g, `r${i % 12}`, "v", (v += 1)));
      g.server.emit(patches);
      await g.clock.run(16);
    }
    await g.clock.run(5_000);
    expect(g.problems()).toEqual([]);
    expect(listReads(g.log).length).toBeLessThanOrEqual(6);
  });
});

describe("T-RV-5 a read that fails in the stream", () => {
  it("the last read comes after the last change, also when the one before it failed", async () => {
    const g = await opened(1);
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await g.clock.run(200);
    g.net.result = "error";
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await g.clock.run(900);
    g.server.emit([cellUpdate(g, "r2", "region", "R0")]);
    await g.clock.run(100);
    g.net.result = "ok";
    await g.clock.run(10_000);
    expect(counts(g)).toEqual(["R0:4", "R1:4", "R2:4"]);
    expect(g.problems()).toEqual([]);
  });
});

describe("T-RV-6 the edge of the second", () => {
  for (const at of [1_000, 1_003, 1_004, 1_005, 1_019, 1_020, 1_021, 1_036]) {
    it(`a change ${at} ms after the first one is on screen`, async () => {
      const g = await opened(1);
      g.net.ms = 10;
      g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
      await g.clock.run(at);
      g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
      await g.clock.run(10_000);
      expect(counts(g)).toEqual(["R0:3", "R1:4", "R2:5"]);
      expect(listReads(g.log)).toHaveLength(2);
      expect(g.problems()).toEqual([]);
    });
  }
});

describe("T-RV-7 a row that is patched on every frame while an answer takes minutes", () => {
  it("the answer lands", async () => {
    const g = await opened(1);
    g.net.ms = 200_000;
    g.grid.refresh();
    await g.clock.run(50);
    for (let i = 1; i <= 12_000; i += 1) {
      g.server.emit([cellUpdate(g, "r0", "v", i)]);
      await g.clock.run(16);
    }
    await g.clock.run(250_000);
    expect(g.grid.getRow("r0")?.v).toBe(12_000);
    expect(g.problems()).toEqual([]);
  }, 60_000);
});

const insert = (g: Grid, id: string, region: string): LivePatch<Item> => {
  const row: Item = { ...g.server.rows[0]!, id, region, pos: 100 };
  g.server.rows = [...g.server.rows, row];
  return { kind: "row-insert", rowId: id, row, index: g.server.rows.length - 1 };
};

describe("T-RV-11 the counts of a selection", () => {
  it("are exact again once an insert and its `group-update` were read", async () => {
    const g = await opened(1, { selection: scopedSelection() });
    g.grid.selectAllMatching();
    await g.clock.run(500);
    const pathKey = encodePathKey([{ field: "region", value: "R0" }]);
    g.server.emit([insert(g, "new", "R0"), { kind: "group-update", pathKey, rowCount: 5 }]);
    expect(g.grid.getSelectionCount().precision).not.toBe("exact");
    await g.clock.run(10_000);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 13, precision: "exact" });
  });
  it("of a ticked group follow its count, also when the tick came during the wait", async () => {
    const g = await opened(1, { selection: scopedSelection() });
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await g.clock.run(300);
    g.server.emit([cellUpdate(g, "r4", "region", "R2")]);
    await g.clock.run(20);
    const group = g.shown().at(-1)!; // R2, which has 6 now and shows 5
    expect(toggleGroupSelection(g.grid, group, "all").ok).toBe(true);
    expect(g.grid.getSelectionCount().precision).not.toBe("exact");
    await g.clock.run(5_000);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 6, precision: "exact" });
  });
});

describe("T-RV-12 a stream of ten minutes", () => {
  it("a value that is named: one read a second, and the last one after it", async () => {
    const g = await opened(1);
    g.net.ms = 60;
    const start = g.clock.t;
    let v = 0;
    while (g.clock.t < start + 600_000) {
      g.server.emit([cellUpdate(g, `r${v % 12}`, "region", `R${(v += 1) % 3}`)]);
      await g.clock.run(100);
    }
    const last = g.clock.t - 100;
    await g.clock.run(10_000);
    const at = listReads(g.log).map((r) => r.at);
    expect(at.length).toBeLessThanOrEqual(602);
    expect(at.length).toBeGreaterThan(550);
    expect(at.at(-1)!).toBeGreaterThanOrEqual(last);
    expect(g.problems()).toEqual([]);
  }, 60_000);
  it("a slow server: a read never before the last one has landed", async () => {
    const g = await opened(1);
    g.net.ms = 3_000;
    const start = g.clock.t;
    let v = 0;
    while (g.clock.t < start + 60_000) {
      g.server.emit([cellUpdate(g, `r${v % 12}`, "region", `R${(v += 1) % 3}`)]);
      await g.clock.run(200);
      expect(g.log.filter((r) => r.open && r.path === "").length).toBeLessThanOrEqual(1);
    }
    await g.clock.run(20_000);
    expect(listReads(g.log).length).toBeLessThanOrEqual(21);
    expect(g.problems()).toEqual([]);
  }, 60_000);
});

describe("T-RV-13 a save in the middle of a stream", () => {
  it("is read at once, and the stream keeps its second", async () => {
    const g = await opened(1);
    g.net.ms = 20;
    const at: number[] = [];
    let v = 0;
    const start = g.clock.t;
    while (g.clock.t < start + 5_000) {
      g.server.emit([cellUpdate(g, `r${v % 12}`, "region", `R${(v += 1) % 3}`)]);
      if (v === 13) {
        at.push(g.clock.t);
        g.server.emit([{ ...cellUpdate(g, "r5", "region", "R1"), origin: "save" }]);
      }
      await g.clock.run(100);
    }
    await g.clock.run(5_000);
    const reads = listReads(g.log).map((r) => r.at);
    expect(reads.some((t) => t >= at[0]! && t <= at[0]! + 40)).toBe(true);
    expect(reads.length).toBeLessThanOrEqual(8);
    expect(g.problems()).toEqual([]);
  });
});

describe("T-RV-14 what else reads the groups, during a stream", () => {
  it("the open row follows its row, and is said to be gone once it is", async () => {
    const g = await opened(1, { openRow: trackOpenRow() } as never);
    const row = interactionOf(g.grid);
    row.setOpenRow("r0");
    for (let i = 0; i < 20; i += 1) {
      g.server.emit([cellUpdate(g, "r0", "region", `R${i % 3}`), cellUpdate(g, "r0", "v", i)]);
      await g.clock.run(100);
    }
    expect(row.getOpenRow()).toBe("r0");
    await g.clock.run(5_000);
    // r0 is in a group that is closed now: only the open row has it.
    expect(row.getOpenRow()).toBe("r0");
    expect(row.getOpenRowData()).toMatchObject({ v: 19, region: "R1" });
    expect(g.problems()).toEqual([]);
  });
  it("a block export during a stream has the rows of the server", async () => {
    const g = await opened(1, { exporter: blockExport(), selection: scopedSelection() });
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await g.clock.run(200);
    g.server.emit([cellUpdate(g, "r4", "region", "R2")]);
    await g.clock.run(20);
    const file = g.grid.exportData({ scope: "all-filtered", format: "csv" } as never);
    await g.clock.run(5_000);
    const result = await file;
    if (!result.ok || result.value.kind !== "download") throw new Error(JSON.stringify(result));
    const text = await new Response(result.value.content as BodyInit).text();
    for (const row of g.server.rows) expect(text).toContain(row.region);
    expect(text.trim().split(/\r?\n/)).toHaveLength(13);
    expect(g.problems()).toEqual([]);
  });
  it("two switches of the mode while a read waits", async () => {
    const g = await opened(1, { live: deferredLive({ mode: "apply" }) });
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await g.clock.run(200);
    g.server.emit([cellUpdate(g, "r4", "region", "R2")]);
    await g.clock.run(20);
    g.grid.setLiveMode("defer");
    g.server.emit([cellUpdate(g, "r7", "region", "R2")]);
    await g.clock.run(20);
    g.grid.setLiveMode("apply");
    await g.clock.run(10_000);
    expect(counts(g)).toEqual(["R0:4", "R1:1", "R2:7"]);
    expect(g.problems()).toEqual([]);
  });
  it("changes that wait are not shown by a read that was left over from before", async () => {
    const g = await opened(1, { live: deferredLive({ mode: "apply" }) });
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await g.clock.run(200);
    g.server.emit([cellUpdate(g, "r4", "region", "R2")]);
    await g.clock.run(300);
    // The last change is on screen, or its read waits for the rest of the second.
    g.grid.setLiveMode("defer");
    g.server.emit([cellUpdate(g, "r7", "region", "R2")]);
    await g.clock.run(5_000);
    const { live } = g.grid.getSnapshot();
    // Either it waits and is not on screen, or it is on screen and nothing waits.
    const shows = counts(g)[2] === "R2:7";
    expect({ shows, waits: (live?.pendingCount ?? 0) > 0 }).toEqual({ shows, waits: !shows });
  });
});

/** A clock whose frames stand still while the tab is hidden, and that may jump. */
class TabClock extends Clock {
  hidden = false;
  jump = 0;
  private held: (() => void)[] = [];
  private readonly clock = new Clock();
  override scheduleAfter = this.clock.scheduleAfter;
  override run = (ms: number): Promise<void> => this.clock.run(ms);
  override scheduleFrame = (run: () => void): (() => void) => {
    let isOff = false;
    const once = (): void => {
      if (isOff) return;
      if (this.hidden) this.held.push(once);
      else run();
    };
    const cancel = this.clock.scheduleFrame(once);
    return () => {
      isOff = true;
      cancel();
    };
  };
  override now = (): number => this.clock.now() + this.jump;
  show(): void {
    this.hidden = false;
    for (const run of this.held.splice(0)) run();
  }
}
const onTab = async () => {
  const g = await opened(1);
  const tab = new TabClock();
  const grid = createGrid<Item>({
    adapter: g.connect(g.server),
    getRowId: (r) => r.id,
    scheduler: tab,
    rowHeight: 32,
    initialViewport: { containerHeight: 640, rowHeight: 32 },
    initialState: g.grid.getState(),
  });
  const both = async (ms: number) => {
    for (let i = 0; i < ms / 20; i += 1) {
      await tab.run(20);
      await g.clock.run(20);
    }
  };
  await both(3_000);
  const shown = () =>
    grid
      .getSnapshot()
      .rows.flatMap((r) =>
        r.kind === "group" ? [`${String(r.group.key)}:${r.group.rowCount}`] : [],
      );
  return { g, tab, grid, both, shown };
};

describe("T-RV-15 a tab that is hidden, and a clock that jumps", () => {
  it("a minute of changes in a hidden tab: right after it shows, with a few reads", async () => {
    const { g, tab, both, shown } = await onTab();
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await both(200);
    tab.hidden = true;
    g.log.length = 0;
    for (let i = 0; i < 60; i += 1) {
      g.server.emit([cellUpdate(g, `r${i % 12}`, "region", `R${(i + 1) % 3}`)]);
      await both(1_000);
    }
    tab.show();
    await both(5_000);
    const of = (key: string) => g.server.rows.filter((r) => r.region === key).length;
    expect(shown()).toEqual(["R0", "R1", "R2"].map((key) => `${key}:${of(key)}`));
  }, 30_000);
  it("a clock that goes back an hour while a read waits: the read still comes", async () => {
    const { g, tab, both, shown } = await onTab();
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await both(200);
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await both(100);
    tab.jump = -3_600_000;
    await both(10_000);
    expect(shown()).toEqual(["R0:3", "R1:4", "R2:5"]);
  }, 30_000);
  it("a clock that goes an hour ahead", async () => {
    const { g, tab, both, shown } = await onTab();
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await both(200);
    tab.jump = 3_600_000;
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await both(5_000);
    expect(shown()).toEqual(["R0:3", "R1:4", "R2:5"]);
  }, 30_000);
});

describe("T-RV-16 a `previousRow` that is missing or wrong, for a row that is not loaded", () => {
  it("missing: the groups are read", async () => {
    const g = await opened(0);
    const { row } = write(g, "r0", { region: "R1" });
    g.server.emit([{ kind: "row-update", rowId: "r0", row } as never]);
    await g.clock.run(5_000);
    expect(counts(g)).toEqual(["R0:3", "R1:5", "R2:4"]);
  });
});

describe("T-RV-17 destroy and start again", () => {
  it("nothing is asked, and nothing is thrown, after a destroy during the wait", async () => {
    const g = await opened(1);
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await g.clock.run(200);
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await g.clock.run(20);
    g.log.length = 0;
    g.grid.destroy();
    await g.clock.run(5_000);
    expect(g.log).toEqual([]);
  });
  it("another query and back while a read waits", async () => {
    const g = await opened(1);
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await g.clock.run(200);
    g.server.emit([cellUpdate(g, "r1", "region", "R2")]);
    await g.clock.run(20);
    g.grid.setGroupBy([]);
    await g.clock.run(30);
    g.server.emit([cellUpdate(g, "r2", "region", "R0")]);
    g.grid.setGroupBy([{ field: "region" }] as never);
    await g.clock.run(5_000);
    expect(counts(g)).toEqual(["R0:4", "R1:4", "R2:4"]);
    expect(g.problems()).toEqual([]);
  });
});

describe("T-RV-18 smaller ones", () => {
  it("after another query the first change is read at once, as after a stop", async () => {
    const g = await opened(1);
    g.server.emit([cellUpdate(g, "r0", "region", "R1")]);
    await g.clock.run(200);
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(300);
    g.log.length = 0;
    const start = g.clock.t;
    g.server.emit([cellUpdate(g, "r3", "region", "R1")]);
    await g.clock.run(3_000);
    expect(listReads(g.log)[0]!.at - start).toBeLessThanOrEqual(40);
  });
  it("a row that gets another id is shown under it", async () => {
    const g = await opened(1);
    const { row, previousRow } = write(g, "r0", { id: "zz" });
    g.server.emit([{ kind: "row-update", rowId: "r0", row, previousRow }]);
    await g.clock.run(5_000);
    expect(g.shown()).toContain("zz");
    expect(g.shown()).not.toContain("r0");
  });
});
