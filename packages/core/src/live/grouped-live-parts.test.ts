/** Live changes in grouped views (ADR-0003) next to the rest of the grid: kept views, saved views, ranges, setData. */
import { describe, expect, it } from "vitest";
import { Clock, open, prng, type Item, type Req } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { GridApi } from "../grid/grid-api";
import { createRequestScheduler } from "../fetch/request-scheduler";
import { encodePathKey } from "../group-tree/path-key";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { canonicalFilterKey } from "../query/canonical-key";
import { scopedSelection } from "../selection/selection-store";
import { toggleGroupSelection } from "../selection/group-selection";
import type { LivePatch } from "./patch";

type Grid = Awaited<ReturnType<typeof open>>;
const items = Array.from({ length: 12 }, (_, i) => ({ region: `R${i % 3}` }));
const change = (g: Grid, id: string, next: Partial<Item>): LivePatch<Item> => {
  const previousRow = g.server.rows.find((r) => r.id === id)!;
  const row = { ...previousRow, ...next };
  g.server.rows = g.server.rows.map((r) => (r === previousRow ? row : r));
  return { kind: "row-update", rowId: id, row, previousRow };
};
const reads = (log: readonly Req[]): number =>
  log.filter(({ path, reason }) => path === "" && reason?.kind !== "aux").length;
const opened = async (options: Parameters<typeof open>[2] = {}) => {
  const g = await open(items, { groupBy: ["region"] }, options);
  g.grid.expandAllGroups();
  await g.clock.run(3_000);
  g.log.length = 0;
  return g;
};
/** One read has landed, and another one waits for its second. */
const waiting = async (options: Parameters<typeof open>[2] = {}) => {
  const g = await opened(options);
  g.server.emit([change(g, "r0", { region: "R1" })]);
  await g.clock.run(300);
  g.server.emit([change(g, "r3", { region: "R1" })]);
  await g.clock.run(20);
  expect(reads(g.log)).toBe(1);
  g.log.length = 0;
  return g;
};

describe("T-LV-115 the flat rows that are kept while the rows are being grouped", () => {
  const kinds: Record<string, (g: Grid) => LivePatch<Item>> = {
    "a value that their sort names": (g) => change(g, "r0", { n: 99 }),
    "an insert": (g) => {
      const row = { ...g.server.rows[0]!, id: "new", n: 5, pos: 50 };
      g.server.rows = [...g.server.rows, row];
      return { kind: "row-insert", rowId: "new", row, index: 6 };
    },
    "a delete": (g) => {
      const row = g.server.rows[4]!;
      g.server.rows = g.server.rows.filter((r) => r !== row);
      return { kind: "row-delete", rowId: row.id, row, index: 4 };
    },
  };
  for (const [name, make] of Object.entries(kinds)) {
    it(`are read again after ${name}, when the groups are undone`, async () => {
      const g = await open(items);
      g.grid.setSort([{ field: "n", direction: "asc" }]);
      await g.clock.run(1_000);
      g.grid.setGroupBy([{ field: "region" }]);
      await g.clock.run(5);
      g.server.emit([make(g)]);
      await g.clock.run(20); // no answer for the groups yet
      g.log.length = 0;
      g.grid.setGroupBy([]);
      await g.clock.run(3_000);
      expect(reads(g.log)).toBeGreaterThan(0);
      expect(g.problems()).toEqual([]);
    });
  }
  it("are read again after a value that only their own sort names, when the groups were never asked for", async () => {
    const requestScheduler = createRequestScheduler({ maxConcurrent: 1, startWhenIdle: true });
    const g = await open(items, {}, { requestScheduler });
    const flat = {
      ...g.grid.getState(),
      sort: [{ field: "n" as const, direction: "asc" as const }],
    };
    g.grid.applyState(flat);
    await g.clock.run(1_000);
    // Another grid of the page has the only slot.
    void requestScheduler.schedule(() => new Promise<void>((r) => g.clock.scheduleAfter(500, r)), {
      owner: {},
      priority: "visible",
      signal: new AbortController().signal,
      label: "other",
    });
    const asked = g.log.length;
    g.grid.applyState({ ...flat, sort: [], groupBy: [{ field: "region" }] });
    await g.clock.run(20);
    g.server.emit([change(g, "r0", { n: 99 })]);
    await g.clock.run(20);
    expect(g.log).toHaveLength(asked);
    g.grid.applyState(flat);
    await g.clock.run(3_000);
    expect(g.problems()).toEqual([]);
  });
  it("are not after a value that it does not name", async () => {
    const g = await open(items);
    g.grid.setGroupBy([{ field: "region" }]);
    await g.clock.run(5);
    g.server.emit([change(g, "r0", { v: 7 })]);
    await g.clock.run(20);
    g.grid.setGroupBy([]);
    await g.clock.run(3_000);
    expect(g.grid.getRow("r0")?.v).toBe(7);
    expect(g.problems()).toEqual([]);
  });
});

describe("T-LV-116 an answer that was read before a change, and lands while the read for it waits", () => {
  it("makes no count of the selection exact", async () => {
    const g = await open(
      items.map((r, i) => ({ ...r, account: `A${i % 2}` })),
      { groupBy: ["region", "account"] },
      { selection: scopedSelection() },
    );
    const idOf = (key: string): string =>
      g.grid.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === key)!.rowId;
    g.server.emit([change(g, "r0", { region: "R1" })]);
    await g.clock.run(300);
    // The groups in R2 are read as they are before the next change: two rows in each account.
    g.net.ms = 200;
    g.grid.toggleGroup(idOf("R2"));
    await g.clock.run(50);
    g.server.emit([change(g, "r2", { account: "A1" })]);
    await g.clock.run(200);
    expect(toggleGroupSelection(g.grid, idOf("A0"), "all").ok).toBe(true);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 2 });
    expect(g.grid.getSelectionCount().precision).not.toBe("exact");
    await g.clock.run(3_000);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 1, precision: "exact" });
  });

  it("nor does the read before, when it lands", async () => {
    const g = await opened({ selection: scopedSelection() });
    const group = g.grid
      .getSnapshot()
      .rows.find((r) => r.kind === "group" && r.group.key === "R1")!;
    toggleGroupSelection(g.grid, group.rowId, "all");
    g.net.ms = 200;
    g.server.emit([change(g, "r0", { region: "R1" })]);
    await g.clock.run(50);
    g.server.emit([change(g, "r3", { region: "R1" })]);
    await g.clock.run(300);
    // It has landed, with five rows in the group. The next one waits for its second.
    expect(reads(g.log)).toBe(1);
    expect(g.log.some((r) => r.open && r.reason?.kind !== "aux")).toBe(false);
    expect(g.grid.getSelectionCount().precision).not.toBe("exact");
    await g.clock.run(3_000);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 6, precision: "exact" });
  });

  it("nor one that a `group-update` came after", async () => {
    const g = await opened({ selection: scopedSelection() });
    g.grid.selectAllMatching();
    await g.clock.run(500);
    g.net.ms = 200;
    g.grid.refresh();
    await g.clock.run(50);
    g.server.rows = [...g.server.rows, { ...g.server.rows[0]!, id: "new", pos: 99 }];
    const pathKey = encodePathKey([{ field: "region", value: "R0" }]);
    g.server.emit([{ kind: "group-update", pathKey, rowCount: 5 }]);
    await g.clock.run(3_000);
    // The list says that 12 rows match, and they are 13.
    expect(g.grid.getSelectionCount().precision).not.toBe("exact");
    g.grid.refresh();
    await g.clock.run(3_000);
    expect(g.grid.getSelectionCount()).toMatchObject({ value: 13, precision: "exact" });
  });

  it("does not bring back a field that the row does not have any more", async () => {
    const g = await open(items.map((r) => ({ ...r, lineValue: 3 })));
    g.net.ms = 200;
    g.grid.refresh();
    await g.clock.run(50);
    const { lineValue: _gone, ...row } = g.server.rows[0]!;
    const previousRow = g.server.rows[0]!;
    g.server.rows = [row, ...g.server.rows.slice(1)];
    g.server.emit([{ kind: "row-update", rowId: "r0", row, previousRow }]);
    g.server.emit([change(g, "r0", { v: 4 })]);
    await g.clock.run(3_000);
    expect(g.grid.getRow("r0")).toEqual({ ...row, v: 4 });
  });
});

describe("T-LV-117 a filter of a kind that the grid does not know", () => {
  it("has no key, whatever is in it: a query with it would have other rows", () => {
    for (const children of [undefined, [], [{ kind: "false" }]]) {
      const unknown = { kind: "of-a-later-version", ...(children && { children }) };
      expect(canonicalFilterKey(unknown as never).ok).toBe(false);
      expect(canonicalFilterKey({ kind: "not", child: unknown } as never).ok).toBe(false);
    }
  });
});

describe("T-LV-119 a saved view that is applied while a read waits", () => {
  for (const [name, act] of Object.entries({
    "of the same query": (g: Grid) => g.grid.applyState(g.grid.getState()),
    "of another query": (g: Grid) =>
      g.grid.applyState({ ...g.grid.getState(), sort: [{ field: "n", direction: "desc" }] }),
    "without groups": (g: Grid) => g.grid.applyState({ ...g.grid.getState(), groupBy: [] }),
  })) {
    it(`${name}: the grid ends with what the server has, and is at rest`, async () => {
      const g = await waiting();
      expect(act(g).ok).toBe(true);
      await g.clock.run(3_000);
      expect(reads(g.log)).toBeLessThanOrEqual(1);
      expect(g.problems()).toEqual([]);
      g.log.length = 0;
      await g.clock.run(3_000);
      expect(g.log).toEqual([]);
    });
  }
});

describe("T-LV-120 a cell range in a grouped view", () => {
  const range = {
    anchor: { rowId: "r0", columnId: "n" },
    focus: { rowId: "r3", columnId: "v" },
  };
  it("stays while values change that the view does not name", async () => {
    const g = await opened();
    g.grid.setCellRanges([range]);
    for (let v = 1; v < 9; v += 1) {
      g.server.emit([change(g, "r0", { v })]);
      await g.clock.run(200);
    }
    expect(g.grid.getSnapshot().cellRanges).toEqual([range]);
    expect(g.log).toEqual([]);
  });
});

describe("T-LV-121 InMemoryAdapter.setData in a grouped view, at random", () => {
  interface Row {
    readonly id: string;
    readonly region: string;
    readonly n: number;
    readonly v: number;
  }
  const columns = [
    { id: "area", field: "region", type: "string" },
    { id: "n", field: "n", type: "number" },
    { id: "v", field: "v", type: "number" },
  ] as const;
  const shown = (grid: GridApi<Row>): string =>
    JSON.stringify(
      grid
        .getSnapshot()
        .rows.map((r) =>
          r.kind === "group"
            ? [r.group.key, r.group.rowCount, r.group.aggregations]
            : r.kind === "data"
              ? grid.getRow(r.rowId)
              : r.kind,
        ),
    );
  const make = (
    rows: readonly Row[],
    state: object,
    clock: Clock,
    pagination: "offset" | "cursor",
  ) => {
    const adapter = new InMemoryAdapter<Row>({
      rows,
      columns: [...columns],
      getRowId: (r) => r.id,
      pagination,
    });
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler: clock,
      rowHeight: 20,
      initialViewport: { containerHeight: 1_200, rowHeight: 20 },
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
        expansionDefaults: ["expanded"],
        ...state,
      } as never,
    });
    return { adapter, grid };
  };
  for (const pagination of ["offset", "cursor"] as const) {
    it(`shows what a new grid shows of the same rows (${pagination} pages)`, async () => {
      for (let seed = 1; seed <= 60; seed += 1) {
        const rand = prng(seed);
        const int = (n: number): number => Math.floor(rand() * n);
        const clock = new Clock();
        const state = {
          groupBy: [{ field: "region" }],
          ...(rand() < 0.5 && { sort: [{ field: "n", direction: rand() < 0.5 ? "asc" : "desc" }] }),
          ...(rand() < 0.4 && {
            filter: { kind: "predicate", predicate: { field: "n", op: "gte", value: 3 } },
          }),
          ...(rand() < 0.5 && { aggregations: [{ function: "sum", field: "v", as: "v" }] }),
        };
        let rows: Row[] = Array.from({ length: 14 }, (_, i) => ({
          id: `r${i}`,
          region: `R${int(3)}`,
          n: int(9),
          v: 0,
        }));
        const { adapter, grid } = make(rows, state, clock, pagination);
        await clock.run(500);
        for (let step = 1; step < 25; step += 1) {
          const dice = rand();
          const at = int(rows.length);
          const next =
            dice < 0.5 ? { v: step } : dice < 0.75 ? { region: `R${int(4)}` } : { n: int(9) };
          if (dice < 0.9) rows = rows.map((r, i) => (i === at ? { ...r, ...next } : r));
          else if (dice < 0.95) rows = rows.filter((_, i) => i !== at);
          else rows = [...rows, { id: `s${step}`, region: `R${int(4)}`, n: int(9), v: step }];
          adapter.setData(rows);
          await clock.run(int(500));
        }
        await clock.run(3_000);
        const fresh = make(rows, state, clock, pagination).grid;
        await clock.run(500);
        expect(shown(grid), `seed ${seed}`).toBe(shown(fresh));
      }
    }, 30_000);
  }
  it("a value that the view does not name costs no request", async () => {
    const clock = new Clock();
    const rows: Row[] = [{ id: "a", region: "R0", n: 1, v: 0 }];
    const { adapter, grid } = make(rows, { groupBy: [{ field: "region" }] }, clock, "offset");
    await clock.run(500);
    const before = grid.diagnostics.getCounters().rowAndGroupRequests;
    for (let v = 1; v < 20; v += 1) {
      adapter.setData([{ ...rows[0]!, v }]);
      await clock.run(100);
    }
    expect(grid.getRow("a")?.v).toBe(19);
    expect(grid.diagnostics.getCounters().rowAndGroupRequests).toBe(before);
  });
});
