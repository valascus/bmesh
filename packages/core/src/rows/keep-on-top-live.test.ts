/** Rows on top of the list (§7.11): live changes, what lets them go, the selection and an export. */
import { describe, expect, it } from "vitest";
import { open, prng, type Config, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { exportServer, gridOn, itemsOf } from "../export/export-server.harness";
import { deferredLive } from "../live/deferred-live";
import { scopedSelection } from "../selection/selection-store";
import { childRows } from "./child-rows";
import { keepOnTop } from "./keep-on-top";
import { internalOf } from "../grid/internal-grid-api";

const start = async (
  count: number,
  config: Partial<Config> = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => {
  const t = await open(
    Array.from({ length: count }, () => ({})),
    { blockSize: 10, ...config },
    { keepOnTop: keepOnTop(), ...options },
  );
  const create = (id: string, pos = 1e6, more: Partial<Item> = {}): Item => {
    const row: Item = { ...t.server.rows[0]!, id, pos, n: 1000, ...more };
    t.server.rows.push(row);
    return row;
  };
  const update = (row: Item, v: number): void => {
    const next = { ...row, v };
    const at = t.server.rows.findIndex(({ id }) => id === row.id);
    if (at >= 0) t.server.rows[at] = next;
    t.server.emit([{ kind: "row-update", rowId: row.id, row: next, previousRow: row }]);
  };
  return { ...t, create, update, settle: () => t.clock.run(2000) };
};

describe("rows on top: live changes", () => {
  it("T-CR-18 a change of the created row counts, however many other rows change meanwhile", async () => {
    const t = await start(1200);
    const done = internalOf(t.grid)._awaitRows!();
    const row = t.create("new1");
    for (const other of t.server.rows.slice(0, 1100)) t.update(other, 1);
    t.update(row, 7);
    await t.settle();
    t.grid.keepOnTop!([row]);
    done();
    await t.settle();
    expect(t.grid.getCellValue("new1", "v")).toBe(7);
  });

  it("T-CR-18 deferredLive: a change of a row on top waits like every other one", async () => {
    const t = await start(60, {}, { live: deferredLive() });
    const row = t.create("new1");
    t.grid.keepOnTop!([row]);
    await t.settle();
    t.update(row, 5);
    t.update(t.server.rows[1]!, 5);
    await t.settle();
    expect(t.grid.getCellValue("r1", "v")).toBe(0);
    expect(t.grid.getCellValue("new1", "v")).toBe(0);
    await t.grid.applyPending();
    await t.settle();
    expect(t.grid.getCellValue("r1", "v")).toBe(5);
    expect(t.grid.getCellValue("new1", "v")).toBe(5);
  });

  it("T-CR-18 deferredLive: a deleted row on top leaves when the user applies it", async () => {
    const t = await start(60, {}, { live: deferredLive() });
    const row = t.create("new1");
    t.grid.keepOnTop!([row]);
    await t.settle();
    t.server.rows = t.server.rows.filter(({ id }) => id !== "new1");
    t.server.emit([{ kind: "row-delete", rowId: "new1", row, index: 60 }]);
    await t.settle();
    expect(t.shown()[0]).toBe("new1");
    await t.grid.applyPending();
    await t.settle();
    expect(t.shown()[0]).toBe("r0");
  });

  it("T-CR-18 a value that only a later read of its block brings shows on top as well", async () => {
    const t = await start(60);
    const row = t.create("new1", 2.5);
    t.grid.keepOnTop!([row]);
    await t.settle();
    t.server.rows[t.server.rows.indexOf(row)] = { ...row, v: 9 }; // nobody tells
    t.grid.invalidate("server");
    await t.settle();
    expect(t.shown().slice(0, 2)).toEqual(["new1", "r0"]);
    expect(t.grid.getCellValue("new1", "v")).toBe(9);
    expect(t.grid.getRenderRow("new1")).toMatchObject({ row: { v: 9 } });
  });

  it("T-CR-18 a move and an insert of the server for a row on top show it once", async () => {
    const t = await start(100);
    const row = t.create("new1", 50.5);
    t.grid.keepOnTop!([row]);
    t.server.emit([{ kind: "row-insert", rowId: "new1", row, index: 51 }]);
    await t.settle();
    row.pos = 3.5;
    t.server.emit([{ kind: "row-move", rowId: "new1", fromIndex: 51, toIndex: 4 } as never]);
    await t.settle();
    expect(t.shown().slice(0, 7)).toEqual(["new1", "r0", "r1", "r2", "r3", "r4", "r5"]);
    t.grid.releaseKeepOnTop!();
    await t.settle();
    expect(t.shown().slice(0, 6)).toEqual(["r0", "r1", "r2", "r3", "new1", "r4"]);
  });
});

describe("rows on top: live changes and other queries", () => {
  it("T-CR-18 a row that two blocks have by now shows on top, and not as loading", async () => {
    const t = await start(1200); // the first request takes 500 rows
    const row = t.create("new1", 700.5);
    t.grid.keepOnTop!([row]);
    await t.scroll(700); // its own block is read
    row.pos = 900.5; // it moves, and nobody tells
    await t.scroll(900); // another block has it as well now
    await t.scroll(0);
    expect(t.shown().slice(0, 2)).toEqual(["new1", "r0"]);
  });

  it("T-CR-18 while the next query loads the row on screen has its newest value", async () => {
    const t = await start(60);
    const row = t.create("new1");
    t.grid.keepOnTop!([row]);
    await t.settle();
    for (const wait of [0, 1, 16, 17, 32]) {
      t.grid.keepOnTop!([row]);
      await t.settle();
      t.update(row, wait + 7);
      await t.clock.run(wait);
      t.grid.setSort([{ field: "n", direction: wait % 2 ? "asc" : "desc" }]);
      expect(t.grid.getRow("new1"), `after ${wait} ms`).toMatchObject({ v: wait + 7 });
      await t.settle();
    }
  });

  it("T-CR-18 the same when a stop drops the change on its way to the screen", async () => {
    const t = await start(60);
    const row = t.create("new1");
    t.grid.keepOnTop!([row]);
    await t.settle();
    t.update(row, 7);
    t.grid.stop();
    t.grid.setSort([{ field: "n", direction: "desc" }]);
    expect(t.grid.getRow("new1")).toMatchObject({ v: 7 });
  });

  it("T-CR-18 a change that is still about the query before reaches the row on top", async () => {
    const t = await start(60);
    t.grid.setSort([{ field: "n", direction: "asc" }]);
    const row = t.create("new1", 1e6, { n: 5000 });
    t.grid.keepOnTop!([row, t.create("new2", 1e6, { n: 5001 })]);
    const next = { ...row, n: 6000 };
    t.server.rows[t.server.rows.indexOf(row)] = next;
    t.server.emit([{ kind: "row-update", rowId: "new1", row: next, previousRow: row }]);
    const gone = t.server.rows.pop()!;
    t.server.emit([{ kind: "row-delete", rowId: gone.id, row: gone, index: 61 }]);
    await t.settle();
    expect(t.grid.getCellValue("new1", "n")).toBe(6000);
    expect(t.grid.getKeepOnTopIds!()).toEqual(["new1"]);
  });

  it("T-CR-18 many changes during a create cost as much as there are, and none is lost", async () => {
    const t = await start(60);
    t.grid.keepOnTop!([t.create("old1")]);
    const done = internalOf(t.grid)._awaitRows!();
    const row = t.create("new1");
    const spent = async (count: number): Promise<number> => {
      // What this process worked, and not how long it took: other programs may have had the processor.
      const from = process.cpuUsage();
      for (let v = 1; v <= count; v += 1) {
        for (const rowId of ["new1", "old1"])
          t.server.emit([{ kind: "cell-update", rowId, field: "v", value: v, previousValue: 0 }]);
      }
      await t.settle();
      const { user, system } = process.cpuUsage(from);
      return (user + system) / 1000;
    };
    await spent(2_000);
    const few = await spent(5_000);
    const many = await spent(40_000);
    expect(many).toBeLessThan(Math.max(few, 20) * 8 * 4); // linear: 8 times; it was 64 times
    t.grid.keepOnTop!([row]);
    done();
    expect(t.grid.getCellValue("new1", "v")).toBe(40_000);
    expect(t.grid.getCellValue("old1", "v")).toBe(40_000);
  });

  it("T-CR-18 a whole row and then fields of it, in the order they came", async () => {
    const t = await start(20);
    const done = internalOf(t.grid)._awaitRows!();
    const row = t.create("new1");
    const cell = (field: "v" | "n", value: number): void =>
      t.server.emit([{ kind: "cell-update", rowId: "new1", field, value, previousValue: 0 }]);
    cell("v", 1);
    t.server.emit([
      { kind: "row-update", rowId: "new1", row: { ...row, v: 2, n: 2 }, previousRow: row },
    ]);
    cell("n", 3);
    await t.settle();
    t.grid.keepOnTop!([row]);
    done();
    expect(t.grid.getRow("new1")).toMatchObject({ v: 2, n: 3 });
  });
});

describe("rows on top: what lets them go", () => {
  it("T-CR-19 a refresh that failed and is tried again lets them go when it lands", async () => {
    const t = await start(60);
    t.grid.keepOnTop!([t.create("new1")]);
    await t.settle();
    t.net.result = "error";
    t.grid.refresh();
    await t.settle();
    t.net.result = "ok";
    t.grid.retry();
    await t.settle();
    expect(t.grid.getKeepOnTopIds!()).toEqual([]);
    expect(t.shown()[0]).toBe("r0");
  });

  it("T-CR-19 a refresh that failed does not let them go later, when the user scrolls", async () => {
    const t = await start(400);
    t.grid.keepOnTop!([t.create("new1")]);
    await t.settle();
    t.net.result = "error";
    t.grid.refresh();
    await t.settle();
    t.net.result = "ok";
    expect(t.grid.getKeepOnTopIds!()).toEqual(["new1"]);
    await t.scroll(200);
    expect(t.grid.getKeepOnTopIds!()).toEqual(["new1"]);
  });

  it("T-CR-19 an answer of before the refresh does not let them go", async () => {
    const t = await start(400);
    t.grid.keepOnTop!([t.create("new1")]);
    await t.settle();
    t.net.ms = 400;
    t.grid.refresh();
    await t.clock.run(200);
    t.net.ms = 1000;
    t.net.result = "error"; // the second refresh, which waits for the first one, will fail
    t.grid.keepOnTop!([t.create("new2")]);
    t.grid.refresh();
    await t.clock.run(300); // the first one has landed
    expect(t.grid.getKeepOnTopIds!()).toEqual(["new2", "new1"]);
  });

  it("T-CR-19 a refresh with `mode: reset` that fails keeps them, as the rows of the list", async () => {
    const t = await start(60);
    t.grid.keepOnTop!([t.create("new1")]);
    await t.settle();
    t.net.result = "error";
    t.grid.refresh({ mode: "reset" });
    await t.settle();
    expect(t.shown()).toContain("r0"); // the list is still on screen
    expect(t.shown()[0]).toBe("new1");
  });

  it("T-CR-19 released while the first block loads, and far down after a jump", async () => {
    const t = await start(400, { maxBlocks: 6 });
    t.grid.keepOnTop!([t.create("new1", 0.5)]);
    await t.scroll(300);
    t.grid.releaseKeepOnTop!();
    await t.scroll(0);
    expect(t.shown().slice(0, 3)).toEqual(["r0", "new1", "r1"]);
    t.grid.refresh({ mode: "reset" });
    t.grid.keepOnTop!(["new1"].filter((id) => t.grid.getRow(id)));
    t.grid.releaseKeepOnTop!();
    await t.settle();
    expect(t.shown().slice(0, 3)).toEqual(["r0", "new1", "r1"]);
  });
});

describe("rows on top: selection", () => {
  it("T-CR-20 select-all has the row once, also when it is taken out again", async () => {
    const t = await start(40, { select: {}, counts: true }, { selection: scopedSelection() });
    const row = t.create("new1", 1e6);
    t.grid.keepOnTop!([row]);
    await t.settle();
    expect(t.grid.selectAllMatching().ok).toBe(true);
    await t.settle();
    expect(t.grid.isRowSelected("new1")).toBe(true);
    t.grid.deselectRows(["new1"]);
    await t.settle();
    expect(t.grid.isRowSelected("new1")).toBe(false);
    expect(t.grid.isRowSelected("r3")).toBe(true);
  });

  it("T-CR-20 select-all does not tick a row on top that the filter leaves out", async () => {
    const t = await start(40, { select: {}, counts: true }, { selection: scopedSelection() });
    const value = "R0";
    t.grid.setFilter({
      kind: "predicate",
      predicate: { field: "region", op: "eq", value },
    } as never);
    await t.settle();
    t.grid.keepOnTop!([t.create("new1", 1e6, { region: "R9" })]);
    await t.settle();
    t.grid.selectAllMatching();
    await t.settle();
    // The count, the export and a bulk action take the 40 rows that match.
    expect(t.grid.getSelectionCount()).toMatchObject({ value: 40 });
    expect(t.grid.isRowSelected("new1")).toBe(false);
  });
});

describe("rows on top: the count of a select-all", () => {
  it("T-CR-20 it has the created rows that match, and says so without a refresh", async () => {
    const t = await start(40, { select: {}, counts: true }, { selection: scopedSelection() });
    t.grid.selectAllMatching();
    await t.settle();
    const rowRequests = t.log.filter(({ reason }) => reason?.kind !== "aux").length;
    t.grid.keepOnTop!([t.create("new1"), t.create("new2")]);
    await t.settle();
    expect(t.grid.getSelectionCount()).toEqual({ value: 42, precision: "exact" });
    expect(["new1", "new2"].every(t.grid.isRowSelected)).toBe(true);
    expect(t.log.filter(({ reason }) => reason?.kind !== "aux")).toHaveLength(rowRequests);
  });

  it("T-CR-20 one that is hidden by the filter can still be ticked by itself", async () => {
    const t = await start(40, { select: {}, counts: true }, { selection: scopedSelection() });
    const value = "R0";
    t.grid.setFilter({
      kind: "predicate",
      predicate: { field: "region", op: "eq", value },
    } as never);
    await t.settle();
    t.grid.selectAllMatching();
    t.grid.keepOnTop!([t.create("new1", 1e6, { region: "R9" })]);
    await t.settle();
    expect(t.grid.isRowSelected("new1")).toBe(false);
    t.grid.selectRows(["new1"]);
    await t.settle();
    expect(t.grid.isRowSelected("new1")).toBe(true);
    expect(t.grid.getSelectionCount()).toMatchObject({ value: 41 });
  });
});

describe("rows on top: export", () => {
  it.each(["all-filtered", "selection"] as const)("T-CR-20 %s has the row once", async (scope) => {
    const rows = itemsOf(40);
    const row = { ...rows[20]!, id: "new1" };
    rows.splice(20, 0, row); // the server has it at its own place
    const { grid, drain } = await gridOn(exportServer(rows), { keepOnTop: keepOnTop() }, 15);
    grid.keepOnTop!([row]);
    await drain();
    if (scope === "selection") grid.selectRows([rows[3]!.id, "new1", rows[31]!.id]);
    const result = await grid.exportData({ format: "csv", scope });
    if (!result.ok) throw new Error(result.error.message);
    const lines = String(result.value.content).split("\r\n").slice(1);
    expect(result.value.rowCount).toBe(scope === "selection" ? 3 : 41);
    expect(lines.filter((line) => line.includes("new1"))).toHaveLength(1);
    expect(lines.findIndex((line) => line.includes("new1"))).toBe(scope === "selection" ? 1 : 20);
  });
});

describe("rows on top, at random: cursor pages, lines, details and waiting changes", () => {
  const run = async (seed: number): Promise<void> => {
    const rand = prng(seed);
    const pick = (n: number): number => Math.floor(rand() * n);
    const mode = seed % 4;
    const t = await start(
      30 + pick(40),
      { pagination: mode === 1 ? "cursor" : "offset", lines: mode === 2, detail: mode === 2 },
      {
        ...(mode === 2
          ? { childRows: childRows(), detailRows: true, detailRowEstimatedHeight: 20 }
          : {}),
        ...(mode === 3 ? { live: deferredLive() } : {}),
      },
    );
    let top: string[] = [];
    let made = 0;
    const steps: string[] = [];
    for (let step = 0; step < 25; step += 1) {
      const kind = pick(8);
      if (kind < 2) {
        const row = t.create(`n${(made += 1)}`, rand() * 60, mode === 2 ? { childCount: 2 } : {});
        const index = t.server.view({}).findIndex(({ id }) => id === row.id);
        if (rand() < 0.7) t.server.emit([{ kind: "row-insert", rowId: row.id, row, index }]);
        t.grid.keepOnTop!([row]);
        top = [row.id, ...top];
      } else if (kind === 2) {
        const known = t.server.rows[pick(t.server.rows.length)]!;
        t.update(known, known.v + 1);
      } else if (kind === 3) t.grid.setViewport({ scrollTop: pick(60) * 20 });
      else if (kind === 4 && mode === 2 && top[0]) {
        if (rand() < 0.5) t.grid.toggleDetail(top[0]);
        else t.grid.toggleChildren(top[0]);
      } else if (kind === 5) {
        t.grid.refresh();
        await t.settle();
        top = [];
      } else if (kind === 6 && mode === 3) {
        void t.grid.applyPending(); // it waits for the clock
      } else await t.clock.run(pick(150));
      steps.push(String(kind));
    }
    t.grid.setViewport({ scrollTop: 0 });
    await t.settle();
    if (mode === 3) {
      void t.grid.applyPending();
      await t.settle();
    }
    const said = `seed ${seed}: ${steps.join()}`;
    const data = t.grid.getSnapshot().rows.filter((row) => row.kind === "data");
    const ids = data.map((row) => row.rowId!);
    expect(new Set(ids).size, said).toBe(ids.length);
    expect(ids.slice(0, top.length), said).toEqual(top.slice(0, ids.length));
    expect(t.grid.getKeepOnTopIds!(), said).toEqual(top);
    for (const id of ids) {
      const own = t.server.rows.find((row) => row.id === id);
      expect(t.grid.getCellValue(id, "v"), `${said}; ${id}`).toBe(own?.v);
    }
    t.grid.refresh({ mode: "reset" });
    await t.settle();
    const after = t.grid
      .getSnapshot()
      .rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []));
    const list = t.server.view({}).map(({ id }) => id);
    expect(after, said).toEqual(list.slice(0, after.length));
  };
  const from = Number(process.env.BMESH_REVIEW_FROM ?? 1);
  const runs = Number(process.env.BMESH_REVIEW_RUNS ?? 120);
  it(`T-CR-18 each row once, the rows on top first, the values of the server (${runs} runs)`, async () => {
    for (let seed = from; seed < from + runs; seed += 1) await run(seed);
  }, 110_000);
});
