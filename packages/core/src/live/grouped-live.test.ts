/**
 * What live changes cost in a grouped view (ADR-0003, council v2-budgets r9 Y1): nothing when the view does
 * not name what changed, else one read at once, at most one a second, and one after the last change.
 */
import { describe, expect, it } from "vitest";
import { open, type Item, type Req } from "../fetch/soak.harness";
import { encodePathKey } from "../group-tree/path-key";
import { scopedSelection } from "../selection/selection-store";
import { totals } from "../totals/totals";
import { deferredLive } from "./deferred-live";
import type { LivePatch, PatchOrigin } from "./patch";

type Grid = Awaited<ReturnType<typeof opened>>;
const rows = Array.from({ length: 12 }, (_, i) => ({ region: `R${i % 3}`, account: `A${i % 2}` }));

/** Three groups, the first two open: a read is 1 request for the list and 2 for rows. */
const opened = async (
  options: Parameters<typeof open>[2] = {},
  config: Parameters<typeof open>[1] = {},
) => {
  const g = await open(rows, { groupBy: ["region"], ...config }, options);
  for (const id of g.shown().slice(0, 2)) g.grid.toggleGroup(id);
  await g.clock.run(3_000);
  g.log.length = 0;
  return g;
};
const READ = 3;

const change = (
  g: Grid,
  id: string,
  next: Partial<Item>,
  kind: "cell-update" | "row-update" = "cell-update",
  origin?: PatchOrigin,
): void => {
  const row = g.server.rows.find((r) => r.id === id)!;
  const now = { ...row, ...next };
  g.server.rows = g.server.rows.map((r) => (r === row ? now : r));
  const from = origin && { origin };
  g.server.emit(
    kind === "row-update"
      ? [{ kind, rowId: id, row: now, previousRow: row, ...from }]
      : Object.keys(next).map((field) => ({
          kind,
          rowId: id,
          field: field as keyof Item,
          value: now[field as keyof Item],
          previousValue: row[field as keyof Item],
          ...from,
        })),
  );
};
/** When each read began: the requests for the list of groups. */
const readsIn = (log: readonly Req[]): number[] =>
  log.filter(({ path }) => path === "").map(({ at }) => at);
const sum = (g: Grid): void => {
  g.grid.setAggregations([{ function: "sum", field: "n", as: "n" }]);
};
const skipped = (g: Grid): number => g.grid.diagnostics.getCounters().groupReadsSkipped;

describe("T-LV-92 a value that a grouped view does not name", () => {
  for (const kind of ["cell-update", "row-update"] as const) {
    it(`is shown, and nothing is read (${kind})`, async () => {
      const g = await opened();
      for (let i = 1; i <= 20; i += 1) {
        change(g, "r0", { v: i }, kind);
        await g.clock.run(100);
      }
      expect(g.grid.getRow("r0")?.v).toBe(20);
      await g.clock.run(5_000);
      expect(g.log).toEqual([]);
      expect(g.problems()).toEqual([]);
      expect(skipped(g)).toBe(20);
    });
  }

  it("also when it is a part of the name that the view has, or the value of a filter", async () => {
    const g = await opened();
    g.grid.setFilter({
      kind: "not",
      child: { kind: "predicate", predicate: { field: "account", op: "eq", value: "n" } },
    });
    await g.clock.run(3_000);
    g.log.length = 0;
    change(g, "r0", { n: 5 }); // `n` is in "region" and in "account"
    await g.clock.run(3_000);
    expect(g.log).toEqual([]);
  });

  it("does not make a count of the selection inexact", async () => {
    const g = await opened({ selection: scopedSelection() });
    g.grid.selectAllMatching();
    await g.clock.run(1_000);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 12, precision: "exact" });
    change(g, "r0", { v: 3 });
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 12, precision: "exact" });
    await g.clock.run(20);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 12, precision: "exact" });
  });

  it("the same with a save of the user", async () => {
    const g = await opened();
    change(g, "r0", { v: 8 }, "row-update", "save");
    expect(g.grid.getRow("r0")?.v).toBe(8);
    await g.clock.run(3_000);
    expect(g.log).toEqual([]);
  });

  it("but it is read again when the row differs from the one that the grid has", async () => {
    const g = await opened();
    const row = { ...g.server.rows[0]!, region: "R1" };
    g.server.rows = [row, ...g.server.rows.slice(1)];
    // The adapter does not know what the grid shows: for it nothing changed.
    g.server.emit([{ kind: "row-update", rowId: "r0", row, previousRow: row }]);
    await g.clock.run(3_000);
    expect(g.log).toHaveLength(READ);
    expect(g.problems()).toEqual([]);
  });
});

describe("T-LV-93 a change that a grouped view names", () => {
  const patches: Record<string, (g: Grid, i: number) => void> = {
    "a new value in a sum": (g, i) => change(g, "r0", { n: 200 + i }),
    "a new value in another group": (g, i) => change(g, "r0", { region: `R${i % 2}` }),
    "an insert": (g, i) => {
      const row: Item = { ...g.server.rows[0]!, id: `new${i}`, pos: 100 + i };
      g.server.rows = [...g.server.rows, row];
      g.server.emit([{ kind: "row-insert", rowId: row.id, row, index: g.server.rows.length - 1 }]);
    },
    "a delete": (g) => {
      const index = g.server.rows.length - 1;
      const row = g.server.rows[index]!;
      g.server.rows = g.server.rows.slice(0, -1);
      g.server.emit([{ kind: "row-delete", rowId: row.id, row, index }]);
    },
    "a move": (g, i) =>
      g.server.emit([{ kind: "row-move", rowId: "r0", fromIndex: i % 2, toIndex: 1 - (i % 2) }]),
  };
  for (const [name, patch] of Object.entries(patches)) {
    it(`${name}: is read at once, then once a second, and once after the last one`, async () => {
      const g = await opened();
      sum(g);
      await g.clock.run(3_000);
      g.log.length = 0;
      const start = g.clock.t;
      // For 2.5 s, 5 times a second at most: a delete takes a row away each time.
      for (let i = 0; i < 10; i += 1) {
        patch(g, i);
        await g.clock.run(250);
      }
      const last = g.clock.t - 250;
      await g.clock.run(10_000);
      const reads = readsIn(g.log);
      expect(reads[0]! - start).toBeLessThanOrEqual(32);
      expect(reads).toHaveLength(4);
      for (const [i, at] of reads.entries()) {
        if (i > 0) expect(at - reads[i - 1]!).toBeGreaterThanOrEqual(1_000);
      }
      expect(reads.at(-1)!).toBeGreaterThanOrEqual(last);
      expect(g.problems()).toEqual([]);
    });
  }

  it("the next read waits until the last one has landed", async () => {
    const g = await opened();
    g.net.ms = 2_500;
    const start = g.clock.t;
    for (let i = 0; i < 40; i += 1) {
      change(g, "r0", { region: `R${i % 2}` });
      await g.clock.run(100);
    }
    await g.clock.run(20_000);
    const reads = readsIn(g.log).map((at) => at - start);
    expect(reads).toHaveLength(3);
    expect(reads[1]! - reads[0]!).toBeGreaterThanOrEqual(2_500);
    expect(reads[2]! - reads[1]!).toBeGreaterThanOrEqual(2_500);
    expect(g.log.filter(({ aborted }) => aborted)).toEqual([]);
    expect(g.problems()).toEqual([]);
  });

  it("does not drop the first list of a view that is on its way", async () => {
    const g = await opened();
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(20);
    change(g, "r0", { region: "R1" });
    await g.clock.run(5_000);
    expect(g.log.filter(({ aborted }) => aborted)).toEqual([]);
    expect(readsIn(g.log)).toHaveLength(2);
    expect(g.problems()).toEqual([]);
  });

  it("shows new values while the read waits", async () => {
    const g = await opened();
    change(g, "r0", { region: "R1" });
    await g.clock.run(200);
    g.log.length = 0;
    change(g, "r3", { region: "R1" });
    change(g, "r6", { v: 4 });
    await g.clock.run(20);
    expect(g.log).toEqual([]);
    expect(g.grid.getRow("r6")?.v).toBe(4);
    expect(g.grid.getRow("r3")?.region).toBe("R1");
  });

  it("a group that is opened while a read waits loads at once, with the groups in it", async () => {
    const g = await opened({}, { groupBy: ["region", "account"] });
    change(g, "r0", { region: "R1" });
    await g.clock.run(300);
    change(g, "r0", { region: "R0" });
    await g.clock.run(20);
    g.log.length = 0;
    g.grid.expandAllGroups();
    await g.clock.run(300);
    // Two levels below what was open, in groups that nothing had loaded.
    expect(g.shown()).toContain("r1");
    expect(g.shown()).toContain("r2");
    expect(readsIn(g.log)).toEqual([]);
  });
});

describe("T-LV-94 what does not wait, while a read for live changes does", () => {
  /** A read has just landed, and the next one waits for the rest of its second. */
  const waiting = async (options: Parameters<typeof open>[2] = {}) => {
    const g = await opened(options);
    change(g, "r0", { region: "R1" });
    await g.clock.run(200);
    change(g, "r0", { region: "R0" });
    await g.clock.run(20);
    expect(readsIn(g.log)).toHaveLength(1);
    g.log.length = 0;
    return g;
  };
  const acts: Record<string, (g: Grid) => void> = {
    "the user's own save": (g) => change(g, "r1", { region: "R0" }, "row-update", "save"),
    "refresh()": (g) => void g.grid.refresh(),
    "refresh({ mode: reset })": (g) => void g.grid.refresh({ mode: "reset" }),
    "invalidate()": (g) => void g.grid.invalidate(),
    onInvalidate: (g) => g.server.observers.forEach((o) => o.onInvalidate?.("said so")),
  };
  for (const [name, act] of Object.entries(acts)) {
    it(`${name}: reads at once, and nothing is left to read`, async () => {
      const g = await waiting();
      act(g);
      await g.clock.run(40);
      expect(readsIn(g.log)).toHaveLength(1);
      await g.clock.run(5_000);
      expect(g.log).toHaveLength(READ);
      expect(g.problems()).toEqual([]);
    });
  }

  it("a later change does not hold up a refresh that waits for the read on its way", async () => {
    const g = await opened();
    g.net.ms = 200;
    change(g, "r0", { region: "R1" });
    await g.clock.run(50);
    g.grid.refresh();
    change(g, "r0", { region: "R0" });
    await g.clock.run(250);
    expect(g.log.filter(({ path }) => path === "").map(({ reason }) => reason?.kind)).toEqual([
      "invalidate",
      "refresh",
    ]);
    await g.clock.run(5_000);
    expect(readsIn(g.log)).toHaveLength(2);
    expect(g.problems()).toEqual([]);
  });

  it("a `group-update` is on screen with the next frame", async () => {
    const g = await waiting();
    const pathKey = encodePathKey([{ field: "region", value: "R2" }]);
    g.server.emit([{ kind: "group-update", pathKey, rowCount: 99 }]);
    await g.clock.run(20);
    const group = g.grid.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === "R2");
    expect(group?.kind === "group" && group.group.rowCount).toBe(99);
  });

  const drops: Record<string, (g: Grid) => void> = {
    "another query": (g) => void g.grid.setSort([{ field: "n", direction: "asc" }]),
    "no groups": (g) => void g.grid.setGroupBy([]),
    "a stop and a start": (g) => {
      g.grid.stop();
      g.grid.start();
    },
    "another adapter": (g) => void g.grid.setAdapter(g.connect(g.server)),
  };
  for (const [name, act] of Object.entries(drops)) {
    it(`${name}: drops the wait`, async () => {
      const g = await waiting();
      act(g);
      await g.clock.run(300);
      g.log.length = 0;
      await g.clock.run(5_000);
      expect(g.log).toEqual([]);
      expect(g.problems()).toEqual([]);
    });
  }

  it("a stop and a start within the second: the next change is read at once", async () => {
    const g = await waiting();
    g.grid.stop();
    g.grid.start();
    await g.clock.run(300);
    g.log.length = 0;
    change(g, "r0", { region: "R2" });
    await g.clock.run(40);
    expect(readsIn(g.log)).toHaveLength(1);
  });

  it("nothing is read after a stop", async () => {
    const g = await waiting();
    g.grid.stop();
    await g.clock.run(5_000);
    expect(g.log).toEqual([]);
  });

  it("changes that wait from now on: what the read would have brought waits with them, for the apply", async () => {
    const g = await waiting({ live: deferredLive({ mode: "apply" }) });
    g.grid.setLiveMode("defer");
    await g.clock.run(5_000);
    expect(g.log).toEqual([]);
    expect(g.grid.getSnapshot().live).toMatchObject({ stale: true, reason: "marked" });
    void g.grid.applyPending();
    await g.clock.run(5_000);
    expect(readsIn(g.log)).toHaveLength(1);
    expect(g.grid.getSnapshot().live?.stale).toBe(false);
    expect(g.problems()).toEqual([]);
  });
});

describe("T-LV-95 what is said from the change on, not from the read on", () => {
  it("a count is not exact, until the groups were read", async () => {
    const g = await opened({ selection: scopedSelection() });
    g.grid.selectAllMatching();
    change(g, "r0", { region: "R1" });
    await g.clock.run(200);
    expect(g.grid.getSelectionCount().precision).toBe("exact");
    change(g, "r0", { region: "R0" });
    expect(g.grid.getSelectionCount().precision).not.toBe("exact");
    for (let i = 0; i < 40; i += 1) {
      await g.clock.run(20);
      expect(g.grid.getSelectionCount().precision).not.toBe("exact");
    }
    await g.clock.run(1_000);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 12, precision: "exact" });
  });
});

describe("T-LV-96 the reason of a read", () => {
  const reasonOf = async (act: (g: Grid) => void): Promise<unknown> => {
    const g = await opened();
    sum(g);
    await g.clock.run(3_000);
    g.log.length = 0;
    act(g);
    await g.clock.run(50);
    const [first] = g.log;
    return first?.reason;
  };
  const of = (detail: string) => ({ kind: "invalidate", source: "grouped-row-move", detail });
  it("names the field and the part of the query, or the kind of the patch", async () => {
    expect(await reasonOf((g) => change(g, "r0", { n: 500 }))).toEqual(of("n (aggregations)"));
    expect(await reasonOf((g) => change(g, "r0", { region: "R1" }, "row-update"))).toEqual(
      of("region (groupBy)"),
    );
    const drop = (g: Grid): void => {
      const row = g.server.rows[0]!;
      g.server.rows = g.server.rows.slice(1);
      g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 0 }]);
    };
    expect(await reasonOf(drop)).toEqual(of("row-delete"));
  });
});

describe("T-LV-97 the subtotals of `totals()`, which no aggregation of the app names", () => {
  it("are read again for a field that they sum, and for no other", async () => {
    const g = await opened({ totals: totals({ columns: ["n"] }) });
    const details = async (next: Partial<Item>): Promise<unknown[]> => {
      g.log.length = 0;
      change(g, "r0", next);
      await g.clock.run(3_000);
      const reads = g.log.filter(({ reason }) => reason?.kind !== "aux");
      return [...new Set(reads.map(({ reason: r }) => r?.kind === "invalidate" && r.detail))];
    };
    expect(await details({ v: 7 })).toEqual([]);
    expect(await details({ n: 777 })).toEqual(["n (aggregations)"]);
    expect(await details({ account: "A9" })).toEqual([]);
    g.grid.setTotals(undefined);
    await g.clock.run(3_000);
    expect(await details({ n: 778 })).toEqual([]);
  });
});

describe("T-PF-15 the grouped stream: 1,000 value changes a second for 4 s (gate, by requests)", () => {
  const stream = async (field: "v" | "n", ms: number) => {
    const g = await opened();
    sum(g);
    await g.clock.run(3_000);
    g.log.length = 0;
    g.net.ms = ms;
    const start = g.clock.t;
    let value = 1_000;
    // A burst per frame, as a socket delivers it.
    while (g.clock.t < start + 4_000) {
      const patches: LivePatch<Item>[] = [];
      for (let i = 0; i < 16; i += 1) {
        value += 1;
        const row = g.server.rows[i % 12]!;
        const now = { ...row, [field]: value };
        g.server.rows = g.server.rows.map((r) => (r === row ? now : r));
        patches.push({
          kind: "cell-update",
          rowId: row.id,
          field,
          value,
          previousValue: row[field],
        });
      }
      g.server.emit(patches);
      await g.clock.run(16);
    }
    const last = g.clock.t - 16;
    await g.clock.run(10_000);
    return { g, reads: readsIn(g.log), last };
  };

  it("no request at all when no changed field is named", async () => {
    const { g } = await stream("v", 120);
    expect(g.log).toEqual([]);
    expect(g.problems()).toEqual([]);
  });

  for (const ms of [5, 120, 900]) {
    it(`at most one read a second, and one after the last change (answers take ${ms} ms)`, async () => {
      const { g, reads, last } = await stream("n", ms);
      expect(reads).toHaveLength(5);
      expect(g.log).toHaveLength(5 * READ);
      for (let i = 1; i < reads.length; i += 1) {
        expect(reads[i]! - reads[i - 1]!).toBeGreaterThanOrEqual(1_000);
      }
      expect(reads.filter((at) => at >= last)).toHaveLength(1);
      expect(g.problems()).toEqual([]);
    });
  }
});
