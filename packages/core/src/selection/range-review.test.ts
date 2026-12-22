/** Reproductions of the review of stream (c). Each test states the wanted behaviour. */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { CreateGridOptions } from "../grid/grid-api";
import type { RangeSelectEvent } from "../grid/events";
import { toggleGroupSelection } from "./group-selection";
import { rangeEndpoint, resolveRange, selectRange } from "./range-resolver";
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

const span = (from: number, to: number, step = 1): string[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => `r${from + i * step}`);
const layer = { selection: scopedSelection({ rangeMode: "replace-layer" }) };
const setup = async (
  options: Partial<CreateGridOptions<Row>> = {},
  tweak?: (a: Adapter<Row>) => Adapter<Row>,
  rows = makeRows(2000),
) => {
  const t = setupServer({ prefetchRows: 0, ...layer, ...options }, tweak, rows);
  const events: RangeSelectEvent[] = [];
  t.grid.events.rangeSelect.subscribe((e) => events.push(e));
  await t.drain();
  const jump = async (index: number) => {
    t.scheduler.advance(500);
    t.grid.setViewport({ scrollTop: index * t.grid.getSnapshot().viewport.rowHeight });
    await t.drain();
  };
  const insert = (id: string, index: number) => {
    const row = { ...t.rows()[0]!, id };
    t.set([...t.rows().slice(0, index), row, ...t.rows().slice(index)]);
    t.patch({ kind: "row-insert", rowId: id, row, index });
    return row;
  };
  const remove = (id: string) => {
    const index = t.rows().findIndex((r) => r.id === id);
    const row = t.rows()[index]!;
    t.set(t.rows().filter((r) => r.id !== id));
    t.patch({ kind: "row-delete", rowId: id, row, index });
  };
  return { ...t, events, jump, insert, remove };
};
/** What a range r3..r805 has beyond, and misses of, the rows of the gesture. */
const diff = (got: readonly string[], want: readonly string[]) => ({
  extra: got.filter((id) => !want.includes(id)),
  missing: want.filter((id) => !got.includes(id)),
});
const wait = async (t: Awaited<ReturnType<typeof setup>>) => {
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

describe("review", () => {
  it("B: changes between two pages of one gap leave no row out", async () => {
    let n = 0;
    let act = () => {};
    const t = await setup({}, (a) => ({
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
    if (result.status === "ok")
      expect(diff(ids(t.grid), span(3, 805))).toEqual({ extra: [], missing: ["r200"] });
  });
  it("C: an answer that repeats a row (unstable order of equal sort values) is not taken", async () => {
    const t = await setup({}, (a) => ({
      ...a,
      getRowIds: async (r) => {
        const got = await a.getRowIds!(r);
        return got.ok
          ? { ...got, value: got.value.map((id) => (id === "r400" ? "r399" : id)) }
          : got;
      },
    }));
    const land = await wait(t);
    const result = await land();
    if (result.status === "ok")
      expect(diff(ids(t.grid), span(3, 805))).toEqual({ extra: [], missing: [] });
  });
  it("D: a row on display outside the range is not selected by an answer about the gap", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    expect(t.grid.getRow("r810")).toBeDefined();
    const next = [...t.rows()];
    [next[400], next[810]] = [next[810]!, next[400]!];
    t.set(next); // no patch
    const done = selectRange(t.grid, "r805");
    await t.drain();
    const result = await done;
    if (result.status === "ok") expect(diff(ids(t.grid), span(3, 805)).extra).toEqual([]);
  });
  it("E: a late insert patch of a row on display does not take it out of the range", async () => {
    const t = await setup();
    const land = await wait(t);
    t.patch({ kind: "row-insert", rowId: "r5", row: t.rows()[5]!, index: 5 });
    await t.drain();
    const result = await land();
    if (result.status === "ok") expect(diff(ids(t.grid), span(3, 805)).missing).toEqual([]);
  });
  it("F: groups opened while the list of groups is read add nothing", async () => {
    const rows = Array.from(
      { length: 900 },
      (_, i): Row => ({
        id: `r${i}`,
        amount: "1",
        side: "bank",
        ccy: `G${String(Math.floor(i / 3)).padStart(3, "0")}`,
      }),
    );
    const t = await setup(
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
    if (result.status === "ok") expect(ids(t.grid)).toHaveLength(4); // r0, r1, r2 and the target
  });
  it("G2: the same, with the changes on the server before the answer is read", async () => {
    const rows = makeRows(2000).map((r, i) => ({ ...r, amount: String(100000 + i) }));
    let act = () => {};
    const t = await setup(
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
        t.change(id, { amount });
        t.patch({ kind: "row-update", rowId: id, row: t.rows().find((r) => r.id === id)! });
      }
    };
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    const done = selectRange(t.grid, "r805");
    await t.drain(20);
    const result = await done;
    if (result.status === "ok") expect(diff(ids(t.grid), span(3, 805)).extra).toEqual([]);
  });
  it("H: a destroyed or stopped grid selects nothing", async () => {
    const t = await setup();
    t.grid.selectRows(["r3"]);
    t.grid.destroy();
    let changes = 0;
    t.grid.events.selectionChange.subscribe(() => (changes += 1));
    await selectRange(t.grid, "r7");
    expect({ ids: ids(t.grid), changes }).toEqual({ ids: ["r3"], changes: 0 });
  });
  it("I: an adapter that never answers does not hold the toolbar for good", async () => {
    const t = await setup({}, (a) => ({ ...a, getRowIds: () => new Promise(() => {}) }));
    t.grid.selectRows(["r3"]);
    await t.jump(800);
    void selectRange(t.grid, "r805");
    for (let i = 0; i < 120; i += 1) {
      t.scheduler.advance(5000);
      await t.drain(1);
    }
    expect(t.grid.getSnapshot().rangeResolving).toBeUndefined();
  });
  it("L: resolveRange by the app during a gesture", async () => {
    const t = await setup();
    const land = await wait(t);
    const at = rangeEndpoint(t.grid, "r801")!;
    await resolveRange(t.grid, at, at);
    const result = await land();
    expect({ status: result.status, events: t.events.length }).toEqual({ status: "ok", events: 1 });
  });
  it("M: the number of requests for a long list of collapsed groups is bounded", async () => {
    const rows = Array.from(
      { length: 20000 },
      (_, i): Row => ({
        id: `r${i}`,
        amount: "1",
        side: "bank",
        ccy: `G${String(i).padStart(5, "0")}`,
      }),
    );
    const t = await setup(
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
    const t = await setup(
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
  it("A: one row deleted, one inserted and then updated: the new one is not selected", async () => {
    const got = await racing((t) => {
      t.remove("r400");
      const row = t.insert("r9001", 500);
      t.patch({ kind: "row-update", rowId: "r9001", row: { ...row, amount: "7" } });
    });
    if (got.status === "ok") expect(got.extra).toEqual([]);
  });
  it("A2: one row deleted, one moved into the gap and then updated: it is not selected", async () => {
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
    if (got.status === "ok") expect(got.extra).toEqual([]);
  });
  it("A3 (control): the same without the update is refused or right", async () => {
    const got = await racing((t) => {
      t.remove("r400");
      t.insert("r9001", 500);
    });
    if (got.status === "ok") expect(got.extra).toEqual([]);
  });
  it("P: the adapter says that everything may have changed (invalidate) while one row came and one left", async () => {
    const got = await racing((t) => {
      const rows = t.rows().filter((r) => r.id !== "r400");
      t.set([...rows.slice(0, 500), { ...rows[0]!, id: "r9001" }, ...rows.slice(500)]);
      t.invalidate();
    });
    if (got.status === "ok") expect(got.extra).toEqual([]);
  });
  it("Q: setAdapter gives the range up", async () => {
    const t = await setup();
    const land = await wait(t);
    t.grid.setAdapter({ ...t.adapter });
    await t.drain();
    const result = await land();
    expect([result.status, ids(t.grid), t.grid.getSnapshot().rangeResolving]).toEqual([
      "error",
      [],
      undefined,
    ]);
  });
  it("R: grouped: row updates that swap a row of the gap's group with one of another group", async () => {
    let act: (() => void) | undefined;
    const t = await setup({ initialState: { groupBy: byCcy } as never }, (a) => ({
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
        t.change(id, { ccy });
        t.patch({ kind: "row-update", rowId: id, row: t.rows().find((r) => r.id === id)! });
      }
    };
    const done = selectRange(t.grid, target);
    await t.drain(30);
    expect(act).toBeUndefined();
    const result = await done;
    if (result.status === "ok")
      expect(diff(ids(t.grid), span(9, Number(target.slice(1)), 4)).extra).toEqual([]);
  });
  it("T: a group opened by hand after the gesture adds nothing", async () => {
    // The answer about the groups is on its way; the user scrolls back and opens one that was closed.
    const rows = Array.from(
      { length: 900 },
      (_, i): Row => ({
        id: `r${i}`,
        amount: "1",
        side: "bank",
        ccy: `G${String(Math.floor(i / 3)).padStart(3, "0")}`,
      }),
    );
    const t = await setup(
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
    if (result.status === "ok") expect(ids(t.grid)).toHaveLength(4);
  });
  it("U: replace-layer: a row that changed groups is not left ticked when its new group is unticked", async () => {
    const t = await setup({ initialState: { groupBy: byCcy } as never });
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.selectRows(["r9", "r1"]); // r1 is the anchor
    await selectRange(t.grid, "r13"); // r1, r5, r9, r13
    t.change("r9", { ccy: "GBP" });
    t.patch({ kind: "row-update", rowId: "r9", row: t.rows().find((r) => r.id === "r9")! });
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
