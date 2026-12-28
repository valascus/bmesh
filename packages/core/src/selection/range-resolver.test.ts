/** Shift-range (master plan §7.5, §8.4.4, D-12, E-60 to E-64, E-164; DV-05-33 to DV-05-38). */
import { describe, expect, it } from "vitest";
import { createLatencyAdapter } from "../../../adapter-kit/src/latency-adapter";
import type { Adapter } from "../adapter/adapter";
import type { RangeSelectEvent } from "../grid/events";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { childRows } from "../rows/child-rows";
import {
  cancelRange,
  rangeEndpoint,
  resolveRange,
  selectRange,
  type RangeResult,
} from "./range-resolver";
import { toggleGroupSelection } from "./group-selection";
import { materialiseSelection } from "./materialise";
import { Sel } from "./sel";
import {
  byCcy,
  ccyKey,
  groupId,
  ids,
  makeRows,
  setup as setupServer,
  type Row,
} from "./selection-server.harness";
import { scopedSelection } from "./selection-store";

const ROW = 40;
const span = (from: number, to: number, step = 1): string[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => `r${from + i * step}`);
const sorted = (list: readonly string[]): string[] =>
  [...list].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
const layer = { selection: scopedSelection({ rangeMode: "replace-layer" }) };

const setup = async (
  options: Partial<CreateGridOptions<Row>> = {},
  tweak?: (a: Adapter<Row>) => Adapter<Row>,
  rows = makeRows(2000),
) => {
  const t = setupServer({ prefetchRows: 0, ...options }, tweak, rows);
  const events: RangeSelectEvent[] = [];
  t.grid.events.rangeSelect.subscribe((e) => events.push(e));
  await t.drain();
  /** Jumps, as with the scrollbar: what is in between is not loaded. */
  const jump = async (index: number): Promise<void> => {
    t.scheduler.advance(500);
    const { rowHeight = ROW } = t.grid.getSnapshot().viewport;
    t.grid.setViewport({ scrollTop: index * rowHeight });
    await t.drain();
  };
  const range = async (id: string, o?: Parameters<typeof selectRange>[2]) => {
    const pending = selectRange(t.grid, id, o);
    await t.drain();
    return pending;
  };
  const insert = (id: string, index: number): Row => {
    const row = { ...t.rows()[0]!, id };
    t.set([...t.rows().slice(0, index), row, ...t.rows().slice(index)]);
    t.patch({ kind: "row-insert", rowId: id, row, index });
    return row;
  };
  const remove = (id: string): void => {
    const index = t.rows().findIndex((r) => r.id === id);
    const row = t.rows()[index]!;
    t.set(t.rows().filter((r) => r.id !== id));
    t.patch({ kind: "row-delete", rowId: id, row, index });
  };
  const asked = (): number => t.log.filter((op) => op === "resolve-range").length;
  return { ...t, events, jump, insert, remove, range, asked, picked: () => sorted(ids(t.grid)) };
};
/** As the finance pane has it. */
const live: typeof setup = (options, tweak, rows) => setup({ ...layer, ...options }, tweak, rows);
const okOf = (result: RangeResult) => {
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result;
};

describe("resolveRange in a flat view", () => {
  it("T-RR-01 takes loaded rows from the cache, at once and without a request", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    const sent = t.log.length;
    void selectRange(t.grid, "r7");
    expect(t.picked()).toEqual(span(3, 7));
    expect(t.grid.getSnapshot().rangeResolving).toBeUndefined();
    await t.drain();
    expect(t.log.length).toBe(sent);
    expect(t.events).toMatchObject([{ rowId: "r7", result: { status: "ok", count: 5 } }]);
  });

  it("T-RR-01 gives the ids in display order, whichever end is the anchor", async () => {
    const t = await setup();
    const [a, b] = [rangeEndpoint(t.grid, "r3")!, rangeEndpoint(t.grid, "r6")!];
    const down = okOf(await resolveRange(t.grid, a, b));
    const up = okOf(await resolveRange(t.grid, b, a));
    expect(down.ids.map((ref) => ref.id)).toEqual(span(3, 6));
    expect(up).toEqual(down);
    expect(ids(t.grid)).toEqual([]);
  });

  it("T-RR-02 asks for the gap by id, with one request, and shows that it waits", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    t.hold("resolve-range");
    const before = t.log.length;
    const done = selectRange(t.grid, "r805");
    expect(t.grid.getSnapshot().rangeResolving).toBe(true);
    await t.drain();
    expect(ids(t.grid)).toEqual(["r3"]);
    expect(t.log.slice(before)).toEqual(["resolve-range"]);
    t.release("resolve-range");
    await t.drain();
    expect(okOf(await done)).toMatchObject({ count: 803, capped: false });
    expect(t.picked()).toEqual(span(3, 805));
    expect(t.grid.getSnapshot().rangeResolving).toBeUndefined();
    expect(t.grid.getSelectionCount()).toEqual({ value: 803, precision: "exact" });
  });

  it("T-RR-02 reads a gap upwards", async () => {
    const t = await setup();
    await t.jump(800);
    t.grid.selectRows(["r805"]);
    await t.jump(0);
    await t.range("r2");
    expect(t.picked()).toEqual(span(2, 805));
  });

  it("T-RR-02 asks in pages of `maxPageSize`", async () => {
    const t = await setup({}, (a) => ({
      ...a,
      capabilities: { ...a.capabilities, maxPageSize: 300 },
    }));
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    await t.range("r805");
    expect(t.picked()).toEqual(span(3, 805));
    expect(t.asked()).toBe(3);
  });

  it("T-RR-04 trims to the limit toward the anchor, and says so (E-62)", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    await t.jump(1500);
    await t.range("r1505");
    expect(t.picked()).toEqual(span(3, 1002));
    expect(t.events[0]!.result).toMatchObject({ count: 1000, capped: true, reason: "limit" });
    t.grid.clearSelection();
    t.grid.selectRows(["r1505"]);
    await t.jump(0);
    await t.range("r2");
    expect(t.picked()).toEqual(span(506, 1505));
  });

  it("T-RR-04 trims loaded rows as well, and exactly the limit is not capped", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    expect(await t.range("r12", { limit: 10 })).toMatchObject({ count: 10, capped: false });
    t.grid.selectRows(["r3"], { replace: true });
    expect(await t.range("r12", { limit: 9 })).toMatchObject({ count: 9, capped: true });
    expect(t.picked()).toEqual(span(3, 11));
  });

  it("T-RR-05 after a sort change it is a click on the row alone, which is the next anchor (E-61)", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    t.grid.setSort([{ field: "id", direction: "desc" }]);
    await t.drain();
    const { rows } = t.grid.getSnapshot();
    const [first, , third] = rows.map((row) => row.rowId);
    expect(await t.range(first!)).toEqual({ status: "stale-anchor" });
    expect(new Set(ids(t.grid))).toEqual(new Set(["r3", first]));
    expect(t.grid.getSnapshot().selectionAnchorId).toBe(first);
    expect(await t.range(third!)).toMatchObject({ status: "ok", count: 3 });
  });

  it("T-RR-05 a deleted anchor is stale, whether a patch said so or not", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    t.patch({ kind: "row-delete", rowId: "r3", row: t.rows()[3]!, index: 3 });
    await t.drain();
    await t.range("r8");
    expect(t.picked()).toEqual(["r8"]);
    t.grid.clearSelection();
    t.grid.selectRows(["r10"]);
    t.set(t.rows().filter((row) => row.id !== "r10"));
    t.grid.refresh();
    await t.drain();
    expect(await t.range("r14")).toEqual({ status: "stale-anchor" });
    expect(t.picked()).toEqual(["r10", "r14"]);
  });

  it("T-RR-05 an anchor that is not loaded any more is checked before it is used", async () => {
    const t = await setup({ blockCache: { blockSize: 50, maxBlocks: 2 }, maxRowsPerRequest: 50 });
    t.grid.selectRows(["r3"]);
    await t.jump(600);
    await t.jump(1200);
    await t.jump(800);
    expect(t.grid.getRow("r3")).toBeUndefined();
    await t.range("r805");
    expect(t.picked()).toEqual(span(3, 805));
    // Another row is in its place now.
    t.grid.clearSelection();
    await t.jump(0);
    t.grid.selectRows(["r3"]);
    await t.jump(600);
    await t.jump(1200);
    await t.jump(800);
    t.set(t.rows().filter((row) => row.id !== "r1" && row.id !== "r900"));
    await t.range("r805");
    expect(t.picked()).toEqual(["r3", "r805"]);
  });

  // Seed 7276: it was taken for a click on the target alone, which was ticked by itself.
  it("T-RR-05 an anchor that leaves the cache while the range is read is no stale one", async () => {
    const t = await setup({ blockCache: { blockSize: 50, maxBlocks: 2 }, maxRowsPerRequest: 50 });
    t.grid.selectRows(["r3"]);
    await t.jump(100);
    // Nobody says so, and no second read can tell what was there.
    t.set(t.rows().filter((row) => row.id !== "r60"));
    t.hold("resolve-range");
    expect(t.grid.getRow("r3")).toBeDefined();
    const pending = selectRange(t.grid, "r105");
    await t.jump(1200);
    expect(t.grid.getRow("r3")).toBeUndefined();
    t.release("resolve-range");
    await t.drain();
    expect(await pending).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(t.picked()).toEqual(["r3"]);
  });

  it("T-RR-05 a row that was ticked before it was loaded is an anchor once it is on display", async () => {
    const t = await setup();
    t.grid.selectRows(["r803"]);
    await t.jump(800);
    await t.range("r805");
    expect(t.picked()).toEqual(span(803, 805));
  });

  it("T-RR-05 another row in the place of an anchor that is not loaded is never taken for it", async () => {
    const t = await setup({ blockCache: { blockSize: 50, maxBlocks: 2 }, maxRowsPerRequest: 50 });
    t.grid.selectRows(["r3"]);
    for (const index of [600, 1200, 800]) await t.jump(index);
    t.set(t.rows().map((row) => (row.id === "r3" ? { ...row, id: "r9001" } : row)));
    expect(await t.range("r805")).toEqual({ status: "stale-anchor" });
    expect(t.picked()).toEqual(["r3", "r805"]);
  });

  it("T-RR-06 without `getRowIds` the rows themselves are read (D-12)", async () => {
    const t = await setup({}, ({ getRowIds: _none, ...rest }) => rest);
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    await t.range("r805");
    expect(t.picked()).toEqual(span(3, 805));
    expect(t.asked()).toBe(1);
    // They came with the ids: nothing is missing for a bulk action.
    expect(t.grid.getSelectedRows().missingIds).toEqual([]);
  });

  it("T-RR-06 a gap that cannot be read ends the range there, and says so (E-63)", async () => {
    const rows = makeRows(600);
    const adapter = new InMemoryAdapter<Row>({
      rows,
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId: (r) => r.id,
      capabilities: { pagination: "cursor" },
    });
    (adapter as { getRowIds?: unknown }).getRowIds = undefined;
    const t = await setup({ adapter, blockCache: { blockSize: 10, maxBlocks: 6 } });
    await t.jump(20);
    await t.jump(40);
    const at = t.grid.getLoadedRowIds().at(-1)!;
    t.grid.selectRows([at]);
    for (let i = 60; i <= 300; i += 20) await t.jump(i);
    const last = t.grid.getLoadedRowIds().at(-1)!;
    t.grid.selectRows([last], { replace: true });
    for (let i = 280; i >= 0; i -= 10) await t.jump(i);
    const result = await t.range("r0");
    if (result.status === "ok" && result.capped) expect(result.reason).toBe("unloaded");
    // Whatever it could read, only rows between the ends.
    for (const id of t.picked())
      expect(Number(id.slice(1))).toBeLessThanOrEqual(Number(last.slice(1)));
  });

  it("T-RR-07 a newer range gives up the older one", async () => {
    const t = await setup(layer);
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    t.hold("resolve-range");
    const older = selectRange(t.grid, "r805");
    const newer = selectRange(t.grid, "r802");
    await t.drain();
    t.release("resolve-range");
    await t.drain();
    expect(await older).toMatchObject({ status: "error", error: { kind: "aborted" } });
    expect(await newer).toMatchObject({ status: "ok", count: 800 });
    expect(t.picked()).toEqual(span(3, 802));
    expect(t.events).toHaveLength(1);
  });

  it.each([
    ["a click on another row", (t) => t.grid.selectRows(["r801"], { replace: true }), ["r801"]],
    ["the same click again", (t) => t.grid.selectRows(["r3"], { replace: true }), ["r3"]],
    ["a cleared selection", (t) => t.grid.clearSelection(), []],
    ["a sort", (t) => void t.grid.setSort([{ field: "id", direction: "desc" }]), ["r3"]],
    ["stop()", (t) => t.grid.stop(), ["r3"]],
    ["destroy()", (t) => t.grid.destroy(), ["r3"]],
  ] as [string, (t: Awaited<ReturnType<typeof setup>>) => void, string[]][])(
    "T-RR-07 %s gives it up: nothing lands late",
    async (_name, act, left) => {
      const t = await setup();
      t.grid.selectRows(["r3"]);
      await t.jump(800);
      t.hold("resolve-range");
      const done = selectRange(t.grid, "r805");
      await t.drain();
      act(t);
      expect(t.grid.getSnapshot().rangeResolving).toBeUndefined();
      t.release("resolve-range");
      await t.drain();
      expect(await done).toMatchObject({ status: "error", error: { kind: "aborted" } });
      expect(ids(t.grid)).toEqual(left);
      expect(t.events).toEqual([]);
    },
  );

  it("T-RR-07 the caller's signal gives it up", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const abort = new AbortController();
    const done = selectRange(t.grid, "r805", { signal: abort.signal });
    abort.abort();
    await t.drain();
    expect(await done).toMatchObject({ status: "error", error: { kind: "aborted" } });
    expect(ids(t.grid)).toEqual(["r3"]);
  });

  it("T-RR-10 a failed request selects nothing, and the anchor stays for another try", async () => {
    let down = true;
    const t = await setup({}, (a) => ({
      ...a,
      getRowIds: (r) =>
        down
          ? Promise.resolve({ ok: false, error: { kind: "network", message: "down" } })
          : a.getRowIds!(r),
    }));
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    await t.range("r805");
    expect(ids(t.grid)).toEqual(["r3"]);
    expect(t.events[0]!.result).toMatchObject({ status: "error", error: { kind: "network" } });
    expect(t.grid.getSnapshot().rangeResolving).toBeUndefined();
    down = false;
    await t.range("r805");
    expect(t.picked()).toEqual(span(3, 805));
  });

  it("T-RR-10 an answer that cannot be read selects nothing", async () => {
    const t = await setup({}, (a) => ({
      ...a,
      getRowIds: () => Promise.resolve({ ok: true, value: null as never }),
    }));
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    expect(await t.range("r805")).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual(["r3"]);
  });

  it("T-RR-11 lines and detail rows are not in a range (D-25)", async () => {
    const t = await setup({ childRows: childRows(), detailRows: true });
    t.grid.selectRows(["r3"]);
    t.grid.toggleDetail("r4");
    await t.drain();
    await t.range("r6");
    expect(t.picked()).toEqual(span(3, 6));
  });
});

describe("the ways to apply a range (SelectionPolicy.rangeMode)", () => {
  it("T-SL-19 toggle-to-target: the range takes the opposite of the target, which is the next anchor", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    await t.range("r8");
    expect(t.picked()).toEqual(span(3, 8));
    expect(t.grid.getSnapshot().selectionAnchorId).toBe("r8");
    await t.range("r5"); // selected: back to not selected
    expect(t.picked()).toEqual(["r3", "r4"]);
    await t.range("r2");
    expect(t.picked()).toEqual(span(2, 5));
  });

  it("T-SL-20 replace-layer: a second one shrinks, grows or turns the range; other rows stay", async () => {
    const t = await setup(layer);
    t.grid.selectRows(["r1", "r12", "r5"]);
    await t.range("r9");
    expect(t.picked()).toEqual(["r1", ...span(5, 9), "r12"]);
    await t.range("r6");
    expect(t.picked()).toEqual(["r1", "r5", "r6", "r12"]);
    await t.range("r12");
    await t.range("r3");
    expect(t.picked()).toEqual(["r1", "r3", "r4", "r5", "r12"]);
    expect(t.grid.getSnapshot().selectionAnchorId).toBe("r5");
  });

  it("T-SL-20 replace-layer: shrinks a range over rows that are not loaded", async () => {
    const t = await setup(layer);
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    await t.range("r805");
    await t.jump(400);
    await t.range("r402");
    expect(t.picked()).toEqual(span(3, 402));
  });

  it("T-SL-20 replace-layer: a live delete in between does not fix the range in place", async () => {
    const t = await setup(layer);
    t.grid.selectRows(["r3"]);
    await t.range("r12");
    const row = t.rows()[5]!;
    t.set(t.rows().filter((r) => r !== row));
    t.patch({ kind: "row-delete", rowId: "r5", row, index: 5 });
    await t.drain();
    await t.range("r6");
    expect(t.picked()).toEqual(["r3", "r4", "r6"]);
  });

  // Seed 7329: until the first rows of the refresh are there, nothing tells where the anchor is.
  it.each([false, true])(
    "T-SL-20 replace-layer: Shift+click on the anchor leaves it alone, during a refresh (%s) too",
    async (isRefreshing) => {
      const t = await live();
      t.grid.selectRows(["r1"]);
      t.grid.selectRows(["r3"]);
      await t.range("r7");
      expect(t.picked()).toEqual(["r1", ...span(3, 7)]);
      if (isRefreshing) t.grid.refresh({ mode: "reset" });
      const pending = selectRange(t.grid, "r3");
      expect(t.picked()).toEqual(["r1", "r3"]);
      await t.drain();
      expect((await pending).status).toBe(isRefreshing ? "stale-anchor" : "ok");
      expect(t.picked()).toEqual(["r1", "r3"]);
    },
  );

  it("T-SL-19 under a select-all the range is excluded, and the count follows", async () => {
    const t = await setup();
    t.grid.selectAllMatching();
    t.grid.deselectRows(["r3"]);
    await t.jump(800);
    await t.range("r805");
    expect(t.grid.getSelection().base).toBe("all");
    expect(sorted([...t.grid.getSelection().exclude.keys()])).toEqual(span(3, 805));
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 2000 - 803, precision: "exact" });
  });

  it("T-SL-20 an anchor that was moved by a live patch keeps its place in the list", async () => {
    const t = await setup(layer);
    t.grid.selectRows(["r3"]);
    t.patch({ kind: "row-move", rowId: "r3", fromIndex: 3, toIndex: 7 });
    t.scheduler.tick();
    await t.range("r9");
    expect(t.picked()).toEqual(["r3", "r8", "r9"]);
  });
});

describe("rows that change while a range is read (DV-05-34)", () => {
  const waiting = async () => {
    const t = await setup(layer);
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    t.hold("resolve-range");
    const done = selectRange(t.grid, "r805");
    await t.drain();
    const land = async (): Promise<RangeResult> => {
      t.release("resolve-range");
      await t.drain();
      return done;
    };
    return { ...t, land };
  };

  it("T-RR-12 a row that arrives between the ends is not selected", async () => {
    const t = await waiting();
    t.insert("r9001", 5);
    t.insert("r9002", 400);
    await t.drain();
    expect((await t.land()).status).toBe("ok");
    expect(t.picked()).toEqual(span(3, 805));
  });

  it("T-RR-12 rows that arrive above it are not selected, also when the answer is older or newer", async () => {
    // The answer is older than the patch.
    const older = await waiting();
    older.insert("r9001", 0);
    await older.drain();
    await older.land();
    expect(older.picked()).toEqual(span(3, 805));
    // The answer has counted a row that the grid has not heard of: it is asked again once it has.
    const t = await setup(layer);
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const row = { ...t.rows()[0]!, id: "r9001" };
    t.set([row, ...t.rows()]);
    t.hold("resolve-range");
    const done = selectRange(t.grid, "r805");
    await t.drain();
    t.patch({ kind: "row-insert", rowId: "r9001", row, index: 0 });
    await t.drain();
    t.release("resolve-range");
    await t.drain();
    expect((await done).status).toBe("ok");
    expect(t.picked()).toEqual(span(3, 805));
  });

  it("T-RR-12 a row that leaves is not selected, loaded or not", async () => {
    const t = await waiting();
    t.remove("r5");
    t.remove("r400");
    await t.drain();
    expect((await t.land()).status).toBe("ok");
    expect(t.picked()).toEqual(span(3, 805).filter((id) => id !== "r5" && id !== "r400"));
  });

  it("T-RR-12 a list that changed without a word selects nothing, and says so", async () => {
    const t = await setup(layer);
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    t.set([...t.rows().slice(0, 300), { ...t.rows()[0]!, id: "r9001" }, ...t.rows().slice(300)]);
    const result = await t.range("r805");
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual(["r3"]);
    // Read again, the same gesture works, and the new row was there this time.
    t.grid.refresh();
    await t.drain();
    await t.jump(0);
    await t.jump(800);
    expect((await t.range("r805")).status).toBe("ok");
    expect(ids(t.grid)).toHaveLength(804);
  });

  it("T-RR-12 a loaded row that moves away stays in the range: the user covered it", async () => {
    const t = await waiting();
    t.patch({ kind: "row-move", rowId: "r10", fromIndex: 10, toIndex: 0 });
    await t.drain();
    await t.land();
    expect(t.picked()).toContain("r10");
  });
});

describe("resolveRange in a grouped view", () => {
  // 500 rows in each of GBP, EUR, USD and JPY: rN is in group N % 4.
  const grouped = async (
    open: readonly string[],
    options: Partial<CreateGridOptions<Row>> = {},
    tweak?: (a: Adapter<Row>) => Adapter<Row>,
  ) => {
    const t = await setup(
      { ...layer, initialState: { groupBy: byCcy } as never, ...options },
      tweak,
    );
    for (const key of open) t.grid.toggleGroup(groupId(t.grid, key));
    await t.drain();
    return t;
  };
  // EUR (r1, r5, …) comes first, then GBP (r0, r4, …), JPY (r3, …) and USD (r2, …).

  it("T-RR-03 a collapsed group adds nothing (E-60)", async () => {
    const t = await grouped(["EUR"]);
    await t.jump(495);
    t.grid.selectRows(["r1997"]);
    t.grid.toggleGroup(groupId(t.grid, "JPY"));
    await t.drain();
    const result = await t.range("r7");
    expect(okOf(result).ids.map((ref) => ref.id)).toEqual(["r1997", "r3", "r7"]);
    expect(ids(t.grid)).not.toContain("r0");
    expect(t.grid.getSelection().include.get("r3")).toBe(ccyKey("JPY"));
  });

  it.each([true, false])(
    "T-RR-08 a gap inside a group is read by its child query, native: %s",
    async (native) => {
      const paths: unknown[] = [];
      const t = await grouped(["EUR"], {}, (a) => ({
        ...a,
        ...(native && {
          getGroupChildren: (req) => {
            if (req.reason?.kind === "aux") paths.push(req.path);
            return a.getRows(
              {
                ...req.query,
                groupBy: [],
                filter: {
                  kind: "predicate",
                  predicate: { field: "ccy", op: "eq", value: req.path[0]!.key },
                },
              },
              req,
            );
          },
        }),
      }));
      t.grid.selectRows(["r9"]);
      await t.jump(400);
      const target = t.grid.getSnapshot().rows.find((row) => row.kind === "data")!.rowId;
      const result = okOf(await t.range(target));
      expect(t.picked()).toEqual(span(9, Number(target.slice(1)), 4));
      expect(result.ids.every((ref) => ref.parent === ccyKey("EUR"))).toBe(true);
      expect(paths.length).toBe(native ? 1 : 0);
      // The group of each row is known: a click on the group reaches them, without a look-up.
      expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
      expect(t.log).not.toContain("resolve-paths");
    },
  );

  it("T-RR-08 a range over several groups, down and up", async () => {
    const t = await grouped([]);
    t.grid.expandAllGroups();
    await t.drain();
    await t.jump(490);
    t.grid.selectRows(["r1957"]); // the 490th of EUR
    await t.jump(1010);
    const { rows } = t.grid.getSnapshot();
    const target = rows.find((row) => row.kind === "data" && row.rowId.endsWith("3"))!.rowId;
    const want = [
      ...span(1957, 1997, 4),
      ...span(0, 1996, 4),
      ...span(3, Number(target.slice(1)), 4),
    ];
    const down = okOf(await t.range(target));
    expect(down.ids.map((ref) => ref.id)).toEqual(want);
    t.grid.selectRows([target], { replace: true });
    await t.jump(485);
    const up = okOf(await t.range("r1957"));
    expect(up.ids.map((ref) => ref.id)).toEqual(want);
  });

  it("T-RR-08 the limit holds across groups, nearest to the anchor", async () => {
    const t = await grouped([]);
    t.grid.expandAllGroups();
    await t.drain();
    t.grid.selectRows(["r1"]);
    await t.jump(1900);
    const target = t.grid.getSnapshot().rows.find((row) => row.kind === "data")!.rowId;
    const result = okOf(await t.range(target));
    expect(result).toMatchObject({ count: 1000, capped: true, reason: "limit" });
    expect(new Set(result.ids.map((ref) => ref.id))).toEqual(
      new Set([...span(1, 1997, 4), ...span(0, 1996, 4)]),
    );
  });

  // Seed 7393: the last row of EUR, next to the range, was left out for one that is farther away.
  it("T-RR-08 a range that the limit ends in the group above has no hole when a row comes there", async () => {
    let act = (): void => {};
    const t = await grouped([], {}, (a) => ({
      ...a,
      getRows: (q, c) => {
        if (c?.reason?.kind === "aux") {
          act();
          act = () => {};
        }
        return a.getRows(q, c);
      },
    }));
    t.grid.expandAllGroups();
    await t.drain();
    const target = t.grid.getSnapshot().rows.find((row) => row.kind === "data")!.rowId;
    await t.jump(800);
    const anchor = t.grid.getSnapshot().rows.find((row) => row.kind === "data")!.rowId;
    t.grid.selectRows([anchor]);
    await t.jump(0);
    act = () => {
      const row = { ...t.rows()[1]!, id: "r9001" };
      t.set([row, ...t.rows()]);
      t.patch({ kind: "row-insert", rowId: row.id, row, index: 0 });
    };
    const result = await t.range(target, { limit: 400 });
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual([anchor]);
  });

  it("T-RR-08 groups that are not loaded are read first, and only open ones add rows", async () => {
    // 300 groups of 3 rows, all open but one that is closed by hand.
    const rows = Array.from({ length: 900 }, (_, i): Row => {
      const g = String(Math.floor(i / 3)).padStart(3, "0");
      return { id: `r${i}`, amount: "1", ccy: `G${g}`, side: "bank" };
    });
    const t = await setup(
      {
        ...layer,
        blockCache: { blockSize: 10, maxBlocks: 20 },
        maxRowsPerRequest: 10,
        initialState: {
          groupBy: byCcy,
          expansionDefaults: ["expanded"],
          collapsedGroups: ['group:ccy:string:"G050"'],
        } as never,
      },
      undefined,
      rows,
    );
    t.grid.selectRows(["r4"]);
    await t.jump(400);
    const shown = t.grid.getSnapshot().rows.filter((row) => row.kind === "data");
    const target = shown[0]!.rowId;
    const n = Number(target.slice(1));
    expect(n).toBeGreaterThan(160);
    const want = span(4, n).filter((id) => ![150, 151, 152].includes(Number(id.slice(1))));
    const down = okOf(await t.range(target));
    if (down.capped) expect(down.reason).toBe("unloaded");
    expect(down.ids.map((ref) => ref.id)).toEqual(want.slice(0, down.count));
    expect(down.count).toBeGreaterThan(150);
  });

  it("T-RR-09 the anchor survives a group that opens or closes elsewhere (E-164)", async () => {
    const t = await grouped(["GBP"]);
    t.grid.selectRows(["r4"]);
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    expect(await t.range("r12")).toMatchObject({ status: "ok", count: 3 });
  });

  it("T-RR-05 an anchor in a group that was closed is stale", async () => {
    const t = await grouped(["EUR", "GBP"]);
    t.grid.selectRows(["r1"]);
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    expect(await t.range("r8")).toEqual({ status: "stale-anchor" });
    expect(t.picked()).toEqual(["r1", "r8"]);
  });

  it("T-SL-19 a range inside a ticked group is excluded from it", async () => {
    const t = await grouped(["EUR"], { selection: scopedSelection() });
    const rule = { pathKey: ccyKey("EUR"), rowCount: 500, dataVersion: 0 };
    t.grid.setSelection(Sel.setGroup(t.grid.getSelection(), rule, "all"));
    t.grid.deselectRows(["r5"]);
    await t.range("r13");
    expect(sorted([...t.grid.getSelection().exclude.keys()])).toEqual(["r5", "r9", "r13"]);
    expect(t.grid.isRowSelected("r17")).toBe(true);
  });
});

describe("resolveRange over a slow network", () => {
  it("T-RR-02 selects exactly the rows between the ends, on the latency adapter", async () => {
    const rows = makeRows(1000);
    const adapter = createLatencyAdapter<Row>(
      new InMemoryAdapter<Row>({
        rows,
        columns: [{ id: "id", field: "id", type: "string" }],
        getRowId: (r) => r.id,
      }),
      { baseMs: 5, jitterMs: 4, seed: 7 },
    );
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      selection: scopedSelection({ rangeMode: "replace-layer" }),
      prefetchRows: 0,
    });
    const until = async (done: () => boolean): Promise<void> => {
      for (let i = 0; i < 400 && !done(); i += 1) await new Promise((r) => setTimeout(r, 5));
      expect(done()).toBe(true);
    };
    await until(() => grid.getRow("r3") !== undefined);
    grid.selectRows(["r3"]);
    grid.setViewport({ scrollTop: 700 * grid.getSnapshot().viewport.rowHeight });
    await until(() => grid.getRow("r702") !== undefined);
    const older = selectRange(grid, "r702");
    expect(grid.getSnapshot().rangeResolving).toBe(true);
    const newer = selectRange(grid, "r701");
    expect(await older).toMatchObject({ status: "error" });
    expect(await newer).toMatchObject({ status: "ok", count: 699 });
    expect(sorted([...grid.getSelection().include.keys()])).toEqual(span(3, 701));
    grid.destroy();
  });
});

/** What a range r3..r805 has beyond, and misses of, the rows of the gesture. */
const diff = (got: readonly string[], want: readonly string[]) => ({
  extra: got.filter((id) => !want.includes(id)),
  missing: want.filter((id) => !got.includes(id)),
});
const reading = async (t: Awaited<ReturnType<typeof setup>>) => {
  t.grid.selectRows(["r3"]);
  await t.jump(800);
  t.hold("resolve-range");
  const done = selectRange(t.grid, "r805");
  await t.drain();
  return async () => {
    t.release("resolve-range");
    await t.drain(20);
    return done;
  };
};

describe("a range is what lay between its ends at the gesture (DV-05-34)", () => {
  it("T-RR-14 changes between two pages of one gap leave no row out", async () => {
    let n = 0;
    let act = () => {};
    const t = await live({}, (a) => ({
      ...a,
      capabilities: { ...a.capabilities, maxPageSize: 300 },
      getRowIds: (r) => {
        n += 1;
        if (n === 2) act();
        return a.getRowIds!(r);
      },
    }));
    act = () => {
      t.remove("r200"); // in the first page
      t.insert("r9001", 600); // after it
    };
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const done = selectRange(t.grid, "r805");
    await t.drain(20);
    const result = await done;
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual(["r3"]);
  });
  it("T-RR-15 an answer that repeats a row (unstable order of equal sort values) is not taken", async () => {
    const t = await live({}, (a) => ({
      ...a,
      getRowIds: async (r) => {
        const got = await a.getRowIds!(r);
        return got.ok
          ? { ...got, value: got.value.map((id) => (id === "r400" ? "r399" : id)) }
          : got;
      },
    }));
    const land = await reading(t);
    const result = await land();
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual(["r3"]);
  });
  it("T-RR-15 a row that is in two gaps of one range is not taken", async () => {
    const t = await live({}, (a) => ({
      ...a,
      getRowIds: async (r) => {
        const got = await a.getRowIds!(r);
        return got.ok
          ? { ...got, value: got.value.map((id) => (id === "r600" ? "r300" : id)) }
          : got;
      },
    }));
    t.grid.selectRows(["r3"]);
    await t.jump(450);
    await t.jump(800);
    const result = await t.range("r805");
    expect(t.asked()).toBeGreaterThan(1);
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
  });
  it.each([true, false])(
    "T-RR-15 a group that is not loaded and has another size than was shown is not taken, larger: %s",
    async (grows) => {
      const t = await live({ initialState: { groupBy: byCcy } as never });
      t.grid.expandAllGroups();
      await t.drain();
      await t.jump(490);
      t.grid.selectRows(["r1957"]); // in EUR; all of GBP is between it and JPY
      await t.jump(1010);
      const row = { ...t.rows()[0]!, id: "r9001" };
      if (grows) t.set([...t.rows().slice(0, 800), row, ...t.rows().slice(800)]);
      else t.set(t.rows().filter((r) => r.id !== "r800"));
      const target = t.grid
        .getSnapshot()
        .rows.find((r) => r.kind === "data" && r.rowId.endsWith("3"))!;
      expect(await t.range(target.rowId)).toMatchObject({ status: "error" });
      expect(ids(t.grid)).toEqual(["r1957"]);
    },
  );
  it.each([1, 2])(
    "T-RR-14 a row deleted above the gap between two of its pages makes no other row fall out, in %s reads",
    async (reads) => {
      let n = 0;
      const t = await live({}, (a) => ({
        ...a,
        capabilities: { ...a.capabilities, maxPageSize: 300 },
        getRowIds: (r) => {
          n += 1;
          // The second page of each read does not start where the first one ended.
          if (n === 2) t.remove("r5");
          if (n === 4 && reads === 2) t.remove("r6");
          return a.getRowIds!(r);
        },
      }));
      t.grid.selectRows(["r3"]);
      await t.jump(800);
      const { status } = await t.range("r805");
      expect(n).toBe(reads === 1 ? 5 : 4);
      expect(status).toBe(reads === 1 ? "ok" : "error");
      const want = reads === 1 ? span(3, 805).filter((id) => id !== "r5") : ["r3"];
      expect(t.picked()).toEqual(want);
    },
  );
  it("T-RR-14 a range that the limit ends inside a gap still has as many rows, when others shift it", async () => {
    let act = (): void => {};
    const t = await live({}, (a) => ({
      ...a,
      getRowIds: (r) => {
        act();
        act = () => {};
        return a.getRowIds!(r);
      },
    }));
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    act = () => {
      t.insert("r9001", 0);
      t.remove("r1500");
    };
    await t.range("r805", { limit: 300 });
    expect(t.picked()).toEqual(span(3, 302));
  });
  it("T-RR-15 an answer that does not reach the row after the gap is not taken for an empty gap", async () => {
    const t = await live();
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const gap = span(3, 805).filter((id) => t.grid.getRow(id) === undefined);
    const first = Number(gap[0]!.slice(1));
    const more = gap.map((id) => ({ ...t.rows()[0]!, id: `x${id}` }));
    t.set([...t.rows().slice(0, first), ...more, ...t.rows().slice(first)]); // no patch
    const done = selectRange(t.grid, "r805");
    // As many rows are deleted somewhere else, and that is announced.
    for (const i of gap.keys()) {
      const row = t.rows().find((r) => r.id === `r${1000 + i}`)!;
      t.patch({ kind: "row-delete", rowId: row.id, row, index: 1000 + i });
    }
    await t.drain(20);
    expect(await done).toMatchObject({ status: "error" });
    expect(ids(t.grid)).toEqual(["r3"]);
  });
  it("T-RR-15 a row on display outside the range is not selected by an answer about the gap", async () => {
    const t = await live();
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    expect(t.grid.getRow("r810")).toBeDefined();
    const next = [...t.rows()];
    [next[400], next[810]] = [next[810]!, next[400]!];
    t.set(next); // no patch
    const done = selectRange(t.grid, "r805");
    await t.drain();
    const result = await done;
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual(["r3"]);
  });
  it("T-RR-12 a late insert patch of a row on display does not take it out of the range", async () => {
    const t = await live();
    const land = await reading(t);
    t.patch({ kind: "row-insert", rowId: "r5", row: t.rows()[5]!, index: 5 });
    await t.drain();
    const result = await land();
    expect(result.status).toBe("ok");
    expect(diff(ids(t.grid), span(3, 805))).toEqual({ extra: [], missing: [] });
  });
  it("T-RR-16 groups opened while the list of groups is read add nothing", async () => {
    const rows = Array.from({ length: 900 }, (_, i): Row => ({
      id: `r${i}`,
      amount: "1",
      side: "bank",
      ccy: `G${String(Math.floor(i / 3)).padStart(3, "0")}`,
    }));
    const t = await live(
      {
        blockCache: { blockSize: 10, maxBlocks: 20 },
        maxRowsPerRequest: 10,
        initialState: { groupBy: byCcy } as never,
      },
      undefined,
      rows,
    );
    t.grid.toggleGroup(groupId(t.grid, "G000"));
    await t.drain();
    t.grid.selectRows(["r0"]);
    await t.jump(200);
    const g = t.grid
      .getSnapshot()
      .rows.filter((r) => r.kind === "group")
      .at(3)!;
    t.grid.toggleGroup(g.rowId);
    await t.drain();
    const target = t.grid.getSnapshot().rows.find((r) => r.kind === "data")!.rowId;
    t.hold("resolve-range");
    const done = selectRange(t.grid, target);
    await t.drain();
    expect(t.grid.getSnapshot().rangeResolving).toBe(true);
    t.grid.expandAllGroups();
    await t.drain();
    t.release("resolve-range");
    await t.drain(60);
    const result = await done;
    expect(result.status).toBe("ok");
    expect(ids(t.grid)).toHaveLength(4); // r0, r1, r2 and the target
  });
  it("T-RR-13 rows whose sort value changes: one leaves the gap, one comes", async () => {
    const rows = makeRows(2000).map((r, i) => ({ ...r, amount: String(100000 + i) }));
    let act = () => {};
    const t = await live(
      { initialState: { sort: [{ field: "amount", direction: "asc" }] } as never },
      (a) => ({
        ...a,
        getRowIds: (r) => {
          act();
          act = () => {};
          return a.getRowIds!(r);
        },
      }),
      rows,
    );
    act = () => {
      for (const [id, amount] of [
        ["r1500", "100450.5"],
        ["r400", "109999"],
      ] as const) {
        const previousRow = t.rows().find((r) => r.id === id)!;
        t.change(id, { amount });
        t.patch({ kind: "row-update", rowId: id, row: { ...previousRow, amount }, previousRow });
      }
    };
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const done = selectRange(t.grid, "r805");
    await t.drain(20);
    const result = await done;
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual(["r3"]);
  });
  it("T-RR-17 a destroyed grid selects nothing", async () => {
    const t = await live();
    t.grid.selectRows(["r3"]);
    t.grid.destroy();
    let changes = 0;
    t.grid.events.selectionChange.subscribe(() => (changes += 1));
    await selectRange(t.grid, "r7");
    expect({ ids: ids(t.grid), changes }).toEqual({ ids: ["r3"], changes: 0 });
  });
  it("T-RR-18 an adapter that never answers does not hold the toolbar for good", async () => {
    const t = await live({}, (a) => ({ ...a, getRowIds: () => new Promise(() => {}) }));
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    void selectRange(t.grid, "r805");
    for (let i = 0; i < 120; i += 1) {
      t.scheduler.advance(5000);
      await t.drain(1);
    }
    expect(t.grid.getSnapshot().rangeResolving).toBeUndefined();
  });
  it("T-RR-19 `resolveRange` by the app leaves the gesture of the user alone", async () => {
    const t = await live();
    const land = await reading(t);
    const at = rangeEndpoint(t.grid, "r801")!;
    await resolveRange(t.grid, at, at);
    const result = await land();
    expect({ status: result.status, events: t.events.length }).toEqual({ status: "ok", events: 1 });
  });
  it("T-RR-20 the number of requests for a long list of collapsed groups is bounded", async () => {
    const rows = Array.from({ length: 20000 }, (_, i): Row => ({
      id: `r${i}`,
      amount: "1",
      side: "bank",
      ccy: `G${String(i).padStart(5, "0")}`,
    }));
    const t = await live(
      { initialState: { groupBy: byCcy } as never },
      (a) => ({
        ...a,
        capabilities: { ...a.capabilities, maxPageSize: 100 },
      }),
      rows,
    );
    t.grid.toggleGroup(groupId(t.grid, "G00000"));
    await t.drain();
    t.grid.selectRows(["r0"]);
    await t.jump(19000);
    const g = t.grid
      .getSnapshot()
      .rows.filter((r) => r.kind === "group")
      .at(3)!;
    t.grid.toggleGroup(g.rowId);
    await t.drain();
    const target = t.grid.getSnapshot().rows.find((r) => r.kind === "data")!.rowId;
    const before = t.log.length;
    const done = selectRange(t.grid, target);
    await t.drain(400);
    await Promise.race([done, Promise.resolve()]);
    expect(t.log.slice(before).filter((op) => op === "resolve-range").length).toBeLessThan(100);
  });
  /** A range r3..r805; `act` changes the server right before it reads the answer about the gap. */
  const racing = async (
    act: (t: Awaited<ReturnType<typeof setup>>) => void,
    options: Partial<CreateGridOptions<Row>> = {},
    rows?: Row[],
  ) => {
    let go: (() => void) | undefined;
    const t = await live(
      options,
      (a) => ({
        ...a,
        getRowIds: (r) => {
          go?.();
          go = undefined;
          return a.getRowIds!(r);
        },
      }),
      rows,
    );
    go = () => act(t);
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const done = selectRange(t.grid, "r805");
    await t.drain(20);
    return { ...diff(ids(t.grid), span(3, 805)), status: (await done).status };
  };
  it.each([false, true])(
    "T-RR-13 a row that is moved out of the gap is not left out in silence, a row deleted elsewhere: %s",
    async (other) => {
      let act: (() => void) | undefined;
      let answer = (): void => {};
      const t = await live({}, (a) => ({
        ...a,
        getRowIds: async (r) => {
          const first = act;
          act = undefined;
          first?.();
          const got = await a.getRowIds!(r);
          if (first) await new Promise<void>((go) => (answer = go));
          return got;
        },
      }));
      act = () => {
        const x = t.rows().find((r) => r.id === "r400")!;
        t.set([...t.rows().filter((r) => r !== x), x]);
        t.patch({ kind: "row-move", rowId: "r400", fromIndex: 400, toIndex: 1999 });
        if (other) t.remove("r1500");
      };
      t.grid.selectRows(["r3"]);
      await t.jump(800);
      const done = selectRange(t.grid, "r805");
      // The grid has moved its rows by the time of the answer, so the second one fits: one row short.
      await t.drain();
      answer();
      await t.drain(20);
      expect(await done).toMatchObject({ status: "error", error: { kind: "adapter" } });
      expect(ids(t.grid)).toEqual(["r3"]);
    },
  );
  it("T-RR-13 a patch counts when it arrives, not with the next frame", async () => {
    const t = await live();
    const land = await reading(t);
    const held = t.rows();
    t.set([...held.slice(0, 400), { ...held[0]!, id: "r9001" }, ...held.slice(401)]);
    t.release("resolve-range"); // this answer is older: the next one has the new row
    void selectRange(t.grid, "r804");
    t.patch({ kind: "row-delete", rowId: "r400", row: held[400]!, index: 400 });
    t.patch({ kind: "row-insert", rowId: "r9001", row: { ...held[0]!, id: "r9001" }, index: 400 });
    for (let i = 0; i < 100; i += 1) await Promise.resolve(); // no frame
    await land();
    expect(ids(t.grid)).not.toContain("r9001");
  });
  it("T-RR-12 a row that is deleted before the gap is read is left out, and nothing else", async () => {
    const got = await racing((t) => t.remove("r400"));
    expect(got).toEqual({ status: "ok", extra: [], missing: ["r400"] });
  });
  it("T-RR-13 a whole row that is updated may be somewhere else in the order of the server", async () => {
    const got = await racing((t) => {
      const x = t.rows().find((r) => r.id === "r1500")!;
      const rest = t.rows().filter((r) => r !== x && r.id !== "r400");
      const gone = t.rows()[400]!;
      t.set([...rest.slice(0, 500), x, ...rest.slice(500)]);
      t.patch({ kind: "row-delete", rowId: "r400", row: gone, index: 400 });
      t.patch({ kind: "row-update", rowId: "r1500", row: { ...x, amount: "7" }, previousRow: x });
    });
    expect(got).toMatchObject({ status: "error", extra: [] });
  });
  it("T-RR-12 a new value of a field that the query does not name changes nothing", async () => {
    const value = (t: Awaited<ReturnType<typeof setup>>, field: "amount" | "side") =>
      t.patch({ kind: "cell-update", rowId: "r400", field, value: "7", previousValue: "x" });
    const sort = { initialState: { sort: [{ field: "amount", direction: "asc" }] } as never };
    const rows = makeRows(2000).map((r, i) => ({ ...r, amount: String(100000 + i) }));
    expect(await racing((t) => value(t, "side"), sort, rows)).toEqual({
      status: "ok",
      extra: [],
      missing: [],
    });
    expect((await racing((t) => value(t, "amount"), sort, rows)).status).toBe("error");
  });
  it("T-RR-18 a range that has no answer after 30 s is an error, and Escape gives one up at once", async () => {
    const t = await live({}, (a) => ({ ...a, getRowIds: () => new Promise(() => {}) }));
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const late = selectRange(t.grid, "r805");
    t.scheduler.advance(31_000);
    expect(await late).toMatchObject({ status: "error", error: { kind: "network" } });
    expect(t.events).toHaveLength(1);
    const given = selectRange(t.grid, "r805");
    cancelRange(t.grid);
    expect(await given).toMatchObject({ status: "error", error: { kind: "aborted" } });
    expect(t.grid.getSnapshot().rangeResolving).toBeUndefined();
    expect(ids(t.grid)).toEqual(["r3"]);
  });
  it("T-RR-13 one row deleted, one inserted and then updated: the new one is not selected", async () => {
    const got = await racing((t) => {
      t.remove("r400");
      const row = t.insert("r9001", 500);
      t.patch({
        kind: "row-update",
        rowId: "r9001",
        row: { ...row, amount: "7" },
        previousRow: row,
      });
    });
    expect(got).toMatchObject({ status: "error", extra: [] });
  });
  it("T-RR-13 one row deleted, one moved into the gap and then updated: it is not selected", async () => {
    const got = await racing((t) => {
      t.remove("r400");
      const x = t.rows().find((r) => r.id === "r1500")!;
      const rest = t.rows().filter((r) => r !== x);
      t.set([...rest.slice(0, 500), x, ...rest.slice(500)]);
      t.patch({ kind: "row-move", rowId: "r1500", fromIndex: 1499, toIndex: 500 });
      t.patch({
        kind: "cell-update",
        rowId: "r1500",
        field: "side",
        value: "bank",
        previousValue: "x",
      } as never);
    });
    expect(got).toMatchObject({ status: "error", extra: [] });
  });
  it("T-RR-13 one row deleted, one inserted, is refused", async () => {
    const got = await racing((t) => {
      t.remove("r400");
      t.insert("r9001", 500);
    });
    expect(got).toMatchObject({ status: "error", extra: [] });
  });
  it("T-RR-13 the adapter says that everything may have changed (invalidate) while one row came and one left", async () => {
    const got = await racing((t) => {
      const rows = t.rows().filter((r) => r.id !== "r400");
      t.set([...rows.slice(0, 500), { ...rows[0]!, id: "r9001" }, ...rows.slice(500)]);
      t.invalidate();
    });
    expect(got).toMatchObject({ status: "error", extra: [] });
  });
  it("T-RR-07 setAdapter gives the range up", async () => {
    const t = await live();
    const land = await reading(t);
    t.grid.setAdapter({ ...t.adapter });
    await t.drain();
    const result = await land();
    expect([result.status, ids(t.grid), t.grid.getSnapshot().rangeResolving]).toEqual([
      "error",
      [],
      undefined,
    ]);
  });
  it("T-RR-13 grouped: row updates that swap a row of the gap's group with one of another group", async () => {
    let act: (() => void) | undefined;
    const t = await live({ initialState: { groupBy: byCcy } as never }, (a) => ({
      ...a,
      getRows: (q, c) => {
        if (c?.reason?.kind === "aux") {
          act?.();
          act = undefined;
        }
        return a.getRows(q, c);
      },
    }));
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.selectRows(["r9"]);
    await t.jump(400);
    const target = t.grid.getSnapshot().rows.find((r) => r.kind === "data")!.rowId;
    act = () => {
      for (const [id, ccy] of [
        ["r800", "EUR"],
        ["r801", "GBP"],
      ] as const) {
        const previousRow = t.rows().find((r) => r.id === id)!;
        t.change(id, { ccy });
        t.patch({ kind: "row-update", rowId: id, row: { ...previousRow, ccy }, previousRow });
      }
    };
    const done = selectRange(t.grid, target);
    await t.drain(30);
    expect(act).toBeUndefined();
    const result = await done;
    expect(result).toMatchObject({ status: "error", error: { kind: "adapter" } });
    expect(ids(t.grid)).toEqual(["r9"]);
  });
  it("T-RR-16 a group opened by hand after the gesture adds nothing", async () => {
    // The answer about the groups is on its way; the user scrolls back and opens one that was closed.
    const rows = Array.from({ length: 900 }, (_, i): Row => ({
      id: `r${i}`,
      amount: "1",
      side: "bank",
      ccy: `G${String(Math.floor(i / 3)).padStart(3, "0")}`,
    }));
    const t = await live(
      {
        blockCache: { blockSize: 10, maxBlocks: 20 },
        maxRowsPerRequest: 10,
        initialState: { groupBy: byCcy } as never,
      },
      undefined,
      rows,
    );
    t.grid.toggleGroup(groupId(t.grid, "G000"));
    await t.drain();
    t.grid.selectRows(["r0"]);
    await t.jump(200);
    t.grid.toggleGroup(
      t.grid
        .getSnapshot()
        .rows.filter((r) => r.kind === "group")
        .at(3)!.rowId,
    );
    await t.drain();
    const target = t.grid.getSnapshot().rows.find((r) => r.kind === "data")!.rowId;
    t.hold("resolve-range");
    const done = selectRange(t.grid, target);
    await t.drain();
    await t.jump(100);
    t.grid.toggleGroup(
      t.grid
        .getSnapshot()
        .rows.filter((r) => r.kind === "group")
        .at(3)!.rowId,
    );
    await t.drain();
    t.release("resolve-range");
    await t.drain(60);
    const result = await done;
    expect(result.status).toBe("ok");
    expect(ids(t.grid)).toHaveLength(4);
  });
  it("T-SL-20 replace-layer: a row that changed groups is not left ticked when its new group is unticked", async () => {
    const t = await live({ initialState: { groupBy: byCcy } as never });
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.selectRows(["r9", "r1"]); // r1 is the anchor
    await selectRange(t.grid, "r13"); // r1, r5, r9, r13
    const previousRow = t.rows()[9]!;
    t.change("r9", { ccy: "GBP" });
    t.patch({ kind: "row-update", rowId: "r9", row: { ...previousRow, ccy: "GBP" }, previousRow });
    await t.drain(30);
    expect(t.grid.getSelection().include.get("r9")).toBe(ccyKey("GBP"));
    await selectRange(t.grid, "r5"); // the range shrinks; r9 was ticked before it
    await t.drain(30);
    expect(ids(t.grid).sort()).toEqual(["r1", "r5", "r9"]);
    t.grid.toggleGroup(groupId(t.grid, "EUR")); // to have the other group in view
    await t.drain();
    expect(toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all").ok).toBe(true);
    expect(toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "none").ok).toBe(true);
    expect(ids(t.grid).sort()).toEqual(["r1", "r5"]);
  });
});

type Server = ReturnType<typeof setupServer>;
const deleteRow = (t: Server, id: string, announce = true): void => {
  const index = t.rows().findIndex((r) => r.id === id);
  const row = t.rows()[index]!;
  t.set(t.rows().filter((r) => r.id !== id));
  if (announce) t.patch({ kind: "row-delete", rowId: id, row, index });
};
const far = async (t: Server, index: number): Promise<void> => {
  t.scheduler.advance(500);
  t.grid.setViewport({ scrollTop: index * t.grid.getSnapshot().viewport.rowHeight });
  await t.drain();
};

describe("ranges that a deletion or the limit cannot excuse", () => {
  it("T-RR-14 a deletion of a row on display does not explain a row that is missing in a gap", async () => {
    let late = (): void => {};
    let pages = 0;
    const t: Server = setupServer(
      { prefetchRows: 0 },
      (a) => ({
        ...a,
        capabilities: { ...a.capabilities, maxPageSize: 300 },
        getRowIds: async (r) => {
          const answer = await a.getRowIds!(r);
          pages += 1;
          if (pages === 1) {
            deleteRow(t, "r50"); // in the gap, announced: the range is read again
            deleteRow(t, "r804"); // on display, announced
          }
          if (pages === 4) {
            // Between two pages of the second read; its patch comes after the answer.
            const row = t.rows().find((x) => x.id === "r150")!;
            const index = t.rows().indexOf(row);
            deleteRow(t, "r150", false);
            late = () => t.patch({ kind: "row-delete", rowId: "r150", row, index });
          }
          return answer;
        },
      }),
      makeRows(2000),
    );
    await t.drain();
    t.grid.selectRows(["r3"]);
    await far(t, 800);
    const pending = selectRange(t.grid, "r805");
    await t.drain();
    late();
    await t.drain();
    const result: RangeResult = await pending;
    const got = new Set(ids(t.grid));
    const covered = t
      .rows()
      .map((r) => r.id)
      .filter((id) => Number(id.slice(1)) >= 3 && Number(id.slice(1)) <= 805);
    const missing = covered.filter((id) => !got.has(id));
    // Every row that is still there, or a refusal: never a selection with a hole.
    expect(result.status === "ok" ? missing : []).toEqual([]);
  });

  it("T-RR-14 a deletion of a row on display does not excuse a row that is somewhere else now", async () => {
    let act = (): void => {};
    const t: Server = setupServer(
      { prefetchRows: 0 },
      (a) => ({
        ...a,
        getRowIds: (r) => {
          act();
          act = () => {};
          return a.getRowIds!(r);
        },
      }),
      makeRows(2000),
    );
    await t.drain();
    t.grid.selectRows(["r3"]);
    await far(t, 800);
    act = () => {
      const row = t.rows().find((r) => r.id === "r399")!;
      t.set([...t.rows().filter((r) => r !== row), row]); // nobody says so
      deleteRow(t, "r804");
    };
    const pending = selectRange(t.grid, "r805");
    await t.drain();
    expect((await pending).status).toBe("error");
    expect(ids(t.grid)).toEqual(["r3"]);
  });

  it("T-RR-15 a range cut by the limit takes no row that came unannounced", async () => {
    let come = true;
    const t: Server = setupServer(
      { prefetchRows: 0 },
      (a) => ({
        ...a,
        getRowIds: (r) => {
          const [first] = t.rows();
          if (come)
            t.set([...t.rows().slice(0, 100), { ...first!, id: "new" }, ...t.rows().slice(100)]);
          come = false;
          return a.getRowIds!(r);
        },
      }),
      makeRows(2000),
    );
    await t.drain();
    t.grid.selectRows(["r3"]);
    await far(t, 800);
    const pending = selectRange(t.grid, "r805", { limit: 200 });
    await t.drain();
    await pending;
    expect(ids(t.grid)).not.toContain("new");
  });

  it("T-RR-07 a range that was given up selects nothing, however late", async () => {
    const wrong: number[] = [];
    for (let n = 0; n < 60; n += 1) {
      const t: Server = setupServer({ prefetchRows: 0 }, undefined, makeRows(2000));
      await t.drain();
      t.grid.selectRows(["r3"]);
      await far(t, 800);
      t.hold("resolve-range");
      const pending = selectRange(t.grid, "r805");
      await t.drain();
      t.release("resolve-range");
      for (let i = 0; i < n; i += 1) await Promise.resolve();
      if (t.grid.getSnapshot().rangeResolving !== true) break;
      cancelRange(t.grid);
      await t.drain();
      await pending;
      if (ids(t.grid).length !== 1) wrong.push(n);
    }
    expect(wrong).toEqual([]);
  });

  it("T-SL-75 an export and an action are refused while a range is read", async () => {
    const sent: unknown[] = [];
    const t: Server = setupServer(
      { prefetchRows: 0 },
      (a) => ({
        ...a,
        exportRows: async (r, ctx) => {
          sent.push(r.selection);
          return a.exportRows!(r, ctx);
        },
      }),
      makeRows(2000),
    );
    await t.drain();
    t.grid.selectRows(["r3"]);
    await far(t, 800);
    t.hold("resolve-range");
    const pending = selectRange(t.grid, "r805");
    await t.drain();
    const exported = t.grid.exportData({ format: "csv", scope: "selection" });
    const read = materialiseSelection(t.grid, { limit: 5000 });
    await t.drain();
    t.release("resolve-range");
    await t.drain();
    await pending;
    const [file, rows] = [await exported, await read];
    expect({
      exportedBeforeTheRange:
        file.ok && JSON.stringify(sent[0]) === '{"kind":"explicit","rowIds":["r3"]}',
      read: rows.status === "ready" ? rows.rows.length : rows.status,
      selected: ids(t.grid).length,
    }).toEqual({ exportedBeforeTheRange: false, read: "error", selected: 803 });
  });
});
