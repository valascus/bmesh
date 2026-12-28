/**
 * A row of a flat list gets another id, such as the one that the server gave to a new item. That is a
 * change of the list and no new value: the list is read again, once, with the reason "row id".
 */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { editSeamsOf } from "../editing/edit-seams";
import { Clock, open, type Item } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import type { RowRemovedEvent } from "../interaction/track-open-row";
import { trackOpenRow } from "../interaction/track-open-row";
import { keepOnTop } from "../rows/keep-on-top";
import { materialiseSelection } from "../selection/materialise";
import { scopedSelection } from "../selection/selection-store";
import { deferredLive } from "./deferred-live";
import type { LivePatch, PatchObserver } from "./patch";

type Opened = Awaited<ReturnType<typeof open>>;
const start = (options: Partial<CreateGridOptions<Item>> = {}, maxPage = 500): Promise<Opened> =>
  open(
    Array.from({ length: 60 }, () => ({})),
    { maxPage },
    { selection: scopedSelection(), ...options },
  );
/** An apply that reads: the answer needs the clock. */
const apply = async (g: Opened) => {
  const result = g.grid.applyPending();
  await g.clock.run(1_000);
  return result;
};
const top = (g: Opened): string[] => g.shown().slice(0, 5);
/** `r2` is `real` on the server, with another value. */
const renamed = (g: Opened): { previousRow: Item; row: Item } => {
  const i = g.server.rows.findIndex(({ id }) => id === "r2");
  const previousRow = g.server.rows[i]!;
  const row = { ...previousRow, id: "real", v: 7 };
  g.server.rows[i] = row;
  return { previousRow, row };
};
const patches: Record<string, (g: Opened) => LivePatch<Item>[]> = {
  "a row patch": (g) => [{ kind: "row-update", rowId: "r2", ...renamed(g) }],
  "cell patches": (g) => {
    renamed(g);
    return [
      { kind: "cell-update", rowId: "r2", field: "v", value: 7, previousValue: 0 },
      { kind: "cell-update", rowId: "r2", field: "id", value: "real", previousValue: "r2" },
    ];
  },
};

describe("a row of a flat list that gets a new id", () => {
  for (const [how, patchesOf] of Object.entries(patches)) {
    for (const deferred of [false, true]) {
      it(`${how}${deferred ? ", deferred" : ""}: shows the new id and value in its place, with one read of the list`, async () => {
        const g = await start(deferred ? { live: deferredLive() } : {});
        const dropped: string[] = [];
        g.grid.events.diagnostic.subscribe(({ kind }) => dropped.push(kind));
        const sent = g.log.length;
        g.server.emit(patchesOf(g));
        await g.clock.run(100);
        if (deferred) {
          expect(top(g)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
          expect(g.log).toHaveLength(sent);
          await apply(g);
        } else await g.clock.run(1_000);
        expect(top(g)).toEqual(["r0", "r1", "real", "r3", "r4"]);
        expect(g.grid.getCellValue("real", "v")).toBe(7);
        expect(g.grid.getCellValue("r2", "v")).toBeUndefined();
        await g.clock.run(2_000);
        expect(g.log.slice(sent).map(({ reason }) => reason)).toEqual([
          deferred
            ? { kind: "apply-pending" }
            : { kind: "invalidate", source: "row", detail: "row id" },
        ]);
        expect(dropped).toEqual([]);
        // Later changes find it.
        g.server.emit([
          { kind: "cell-update", rowId: "real", field: "v", value: 8, previousValue: 7 },
        ]);
        if (deferred) await g.grid.applyPending();
        await g.clock.run(100);
        expect(g.grid.getCellValue("real", "v")).toBe(8);
        g.grid.destroy();
      });
    }
  }

  it("a ticked row loses its tick: for the selection it is a new row", async () => {
    const g = await start();
    g.grid.selectRows(["r2", "r3"]);
    g.server.emit(patches["a row patch"]!(g));
    await g.clock.run(1_000);
    expect([...g.grid.getSelection().include.keys()]).toEqual(["r3"]);
    g.grid.destroy();
  });

  it("an answer from before the change gets it too", async () => {
    const g = await start();
    g.net.ms = 500;
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(100);
    g.server.emit(patches["a row patch"]!(g));
    await g.clock.run(2_000);
    expect(top(g)).toEqual(["r0", "r1", "real", "r3", "r4"]);
    g.grid.destroy();
  });

  it("an id that another loaded row has is refused: one of the two would never show", async () => {
    const g = await start();
    const { row } = renamed(g);
    g.server.emit([
      { kind: "row-update", rowId: "r2", previousRow: row, row: { ...row, id: "r4" } },
    ]);
    await g.clock.run(100);
    expect(top(g)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    g.grid.destroy();
  });

  it("the same row object with another id, read again, shows the new id", async () => {
    // An app that keeps its rows in memory and writes the id of the server into one of them.
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}` }) as Item);
    const g = await start();
    const { capabilities, columns } = g.connect(g.server);
    g.grid.setAdapter({
      capabilities,
      columns,
      getRows: () =>
        Promise.resolve({
          ok: true as const,
          value: { kind: "flat" as const, rows, totalCount: rows.length },
        }),
    });
    await g.clock.run(1_000);
    expect(g.shown()).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    rows[2]!.id = "real";
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(1_000);
    expect(g.shown()).toEqual(["r0", "r1", "real", "r3", "r4"]);
    g.grid.destroy();
  });
});

/** Changes a row on the server; the patch that tells it. */
const change = (g: Opened, rowId: string, to: Partial<Item>): LivePatch<Item> => {
  const i = g.server.rows.findIndex(({ id }) => id === rowId);
  const previousRow = g.server.rows[i]!;
  const row = { ...previousRow, ...to };
  g.server.rows[i] = row;
  return { kind: "row-update", rowId, row, previousRow };
};
const values = (g: Opened): string[] =>
  top(g).map((id) => `${id}=${String(g.grid.getCellValue(id, "v"))}`);

describe("a new id next to other changes", () => {
  for (const deferred of [false, true]) {
    const mode = deferred ? "deferred" : "apply";
    const opened = (): Promise<Opened> => start(deferred ? { live: deferredLive() } : {});
    const applied = async (g: Opened) => {
      await g.clock.run(100);
      const result = deferred ? await apply(g) : undefined;
      await g.clock.run(3_000);
      return result;
    };

    // An adapter that compares the fields of a row comes to the id first.
    it(`${mode}: cell patches of one row, the id first: the others are not lost`, async () => {
      const g = await opened();
      renamed(g);
      g.server.emit([
        { kind: "cell-update", rowId: "r2", field: "id", value: "real", previousValue: "r2" },
        { kind: "cell-update", rowId: "r2", field: "v", value: 7, previousValue: 0 },
      ]);
      await applied(g);
      expect(g.grid.getCellValue("real", "v")).toBe(7);
      g.grid.destroy();
    });

    it(`${mode}: two rows swap their ids in one batch: the grid shows what the server has`, async () => {
      const g = await opened();
      const { row: second, ...a } = change(g, "r2", { id: "swap", v: 2 }) as Extract<
        LivePatch<Item>,
        { kind: "row-update" }
      >;
      const b = change(g, "r4", { id: "r2", v: 4 });
      change(g, "swap", { id: "r4" });
      g.server.emit([{ ...a, row: { ...second, id: "r4" } }, b]);
      await applied(g);
      expect(values(g)).toEqual(["r0=0", "r1=0", "r4=2", "r3=0", "r2=4"]);
      g.grid.destroy();
    });

    // Right steps, one after the other. What waits is kept by id, and the later change of `r2` takes
    // the place of the one in which another row left that id.
    it(`${mode}: an id that is used again, and changes once more, is of the row that has it now`, async () => {
      const g = await opened();
      g.server.emit([
        change(g, "r2", { id: "swap", v: 2 }),
        change(g, "r4", { id: "r2", v: 4 }),
        change(g, "swap", { id: "r4" }),
        change(g, "r2", { v: 5 }),
      ]);
      await applied(g);
      expect(values(g)).toEqual(["r0=0", "r1=0", "r4=2", "r3=0", "r2=5"]);
      g.grid.destroy();
    });
  }

  it("the apply names the row with the new id as changed", async () => {
    const g = await start({ live: deferredLive() });
    g.server.emit([change(g, "r2", { id: "real", v: 7 })]);
    await g.clock.run(100);
    expect(await apply(g)).toEqual({ ok: true, value: { changedRowIds: ["real"] } });
    g.grid.destroy();
  });

  it("an answer from before both does not take back a value that came under the new id", async () => {
    const g = await start();
    g.net.ms = 500;
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(100);
    g.server.emit([change(g, "r2", { id: "real", v: 7 })]);
    await g.clock.run(50);
    g.server.emit([change(g, "real", { v: 9 })]);
    // The row is there under its new id with the first answer, and has the last value with the next one.
    await g.clock.run(3_000);
    expect(g.grid.getCellValue("real", "v")).toBe(9);
    g.grid.destroy();
  });

  // The contract of `getRowId`: a row with a new id is a new row for the selection. What must not happen
  // is that the mark ends on another row.
  for (const how of ["apply", "deferred", "grouped", "an invalidate in the same frame"] as const) {
    it(`${how}: under a select-all a row with a new id is selected like any other, and no row gets its mark`, async () => {
      const g = await start(how === "deferred" ? { live: deferredLive() } : {});
      if (how === "grouped") {
        g.grid.setGroupBy([{ field: "region" }]);
        g.grid.expandAllGroups();
        await g.clock.run(1_000);
      }
      g.grid.selectAllMatching();
      g.grid.deselectRows(["r2"]);
      await g.clock.run(1_000);
      expect(g.grid.getSelectionCount().value).toBe(59);
      g.server.emit([
        change(g, "r2", { id: "swap" }),
        change(g, "r4", { id: "r2" }),
        change(g, "swap", { id: "r4" }),
      ]);
      const out = (): string[] =>
        ["r2", "r3", "r4"].filter((rowId) => !g.grid.isRowSelected(rowId));
      if (how === "an invalidate in the same frame") {
        for (const observer of g.server.observers) observer.onInvalidate?.();
      }
      await g.clock.run(1_000);
      if (how === "deferred") {
        expect(out()).toEqual(["r2"]); // the list on screen has the old ids
        await apply(g);
      }
      expect(out()).toEqual([]);
      await g.clock.run(3_000);
      expect(g.grid.getSelectionCount().value).toBe(60);
      g.grid.destroy();
    });
  }

  it("deferred: a row that is not loaded does not show its new id among the rows of before", async () => {
    const g = await start({ live: deferredLive() }, 10);
    expect(g.grid.getRow("r50")).toBeUndefined();
    g.server.emit([change(g, "r50", { id: "real" })]);
    const sent = g.log.length;
    await g.scroll(48);
    // Nothing tells where the rows of before are: one newer list is read, and it is marked.
    const reads = g.log.slice(sent);
    expect(new Set(reads.map(({ range }) => JSON.stringify(range))).size).toBe(reads.length);
    for (const { reason } of reads) {
      expect(reason).toEqual({ kind: "invalidate", source: "row", detail: "newer-list" });
    }
    expect(reads.length).toBeGreaterThan(0);
    expect(g.grid.getSnapshot().live!.stale).toBe(true);
    await apply(g);
    expect(g.grid.getRow("real")).toBeDefined();
    expect(g.grid.getSnapshot().live!.stale).toBe(false);
    g.grid.destroy();
  });

  it("a new item that is kept on top stays there when it gets its id", async () => {
    const g = await start({ keepOnTop: keepOnTop() });
    const previousRow = { ...g.server.rows[0]!, id: "temporary", v: 1 };
    g.grid.keepOnTop!([previousRow]);
    await g.clock.run(100);
    expect(top(g)[0]).toBe("temporary");
    const row = { ...previousRow, id: "real" };
    g.server.emit([{ kind: "row-update", rowId: "temporary", row, previousRow }]);
    await g.clock.run(100);
    expect(top(g)[0]).toBe("real");
    g.grid.destroy();
  });

  it("a new id and back in one batch: the app does not hear that the row was removed", async () => {
    const g = await start({ openRow: trackOpenRow() });
    const gone: string[] = [];
    const events = g.grid.events as unknown as {
      rowRemoved: { subscribe(listener: (event: RowRemovedEvent) => void): void };
    };
    events.rowRemoved.subscribe(({ rowIds }) => gone.push(...rowIds));
    g.server.emit([change(g, "r2", { id: "real" }), change(g, "real", { id: "r2", v: 8 })]);
    await g.clock.run(1_000);
    expect(values(g)[2]).toBe("r2=8");
    expect(gone).not.toContain("r2");
    g.grid.destroy();
  });
});

const remove = (g: Opened, rowId: string): LivePatch<Item> => {
  const index = g.server.rows.findIndex(({ id }) => id === rowId);
  const [row] = g.server.rows.splice(index, 1);
  return { kind: "row-delete", rowId, row: row!, index };
};
/** An editor of the row, as an editing package opens it. */
const edit = (grid: GridApi<Item>, rowId: string) => {
  const seams = editSeamsOf(grid);
  const attached = seams.attachEditController({
    canEdit: () => true,
    activate: () => true,
  } as never);
  if (!attached.ok) throw new Error("not attached");
  const set = (state: unknown) => seams.setCellEditState(rowId, "v", state as never);
  set({ phase: "editing", token: 1 });
  return { close: () => set(undefined), detach: attached.value };
};

describe("a mark never goes to another row (INV-6)", () => {
  // The numbers of the lines of an order: line 2 goes, and those after it move up. Right steps.
  for (const deferred of [false, true]) {
    const mode = deferred ? "deferred" : "apply";
    const opened = () => start(deferred ? { live: deferredLive() } : {});
    const push = async (g: Opened, patches: readonly LivePatch<Item>[]) => {
      g.server.emit(patches);
      await g.clock.run(100);
      if (deferred) void g.grid.applyPending();
      await g.clock.run(3_000);
    };
    it(`${mode}: a row that gets the id of one deleted before it in the batch has no tick, nor has another one`, async () => {
      const g = await opened();
      g.grid.selectRows(["r3"]);
      await push(g, [remove(g, "r2"), change(g, "r3", { id: "r2" })]);
      expect([...g.grid.getSelection().include.keys()]).toEqual([]);
      g.grid.destroy();
    });
    it(`${mode}: and is selected with all the others by a select-all`, async () => {
      const g = await opened();
      g.grid.selectAllMatching();
      g.grid.deselectRows(["r3"]);
      await push(g, [remove(g, "r2"), change(g, "r3", { id: "r2" })]);
      expect(g.shown().filter((id) => !g.grid.isRowSelected(id))).toEqual([]);
      expect(g.grid.getSelection().exclude.size).toBe(0);
      g.grid.destroy();
    });
    it(`${mode}: the old id is given to a row that comes: the mark is not on that one`, async () => {
      for (const isTicked of [true, false]) {
        const g = await opened();
        if (isTicked) g.grid.selectRows(["r3"]);
        else {
          g.grid.selectAllMatching();
          g.grid.deselectRows(["r3"]);
        }
        const patch = change(g, "r3", { id: "real" });
        const row = { ...g.server.rows[4]!, id: "r3", pos: 4.5 };
        g.server.rows.splice(5, 0, row);
        await push(g, [patch, { kind: "row-insert", rowId: "r3", row, index: 5 }]);
        expect(g.shown().slice(2, 7)).toEqual(["r2", "real", "r4", "r3", "r5"]);
        expect(g.grid.isRowSelected("r3")).toBe(!isTicked);
        expect(g.grid.isRowSelected("real")).toBe(!isTicked);
        g.grid.destroy();
      }
    });
    it(`${mode}: rows that are numbered anew, told in the order of the list: no row has the mark of another one`, async () => {
      const g = await opened();
      g.grid.selectAllMatching();
      g.grid.deselectRows(["r2"]);
      const before = g.server.rows.map((row) => ({ ...row }));
      const patches = [2, 3, 4].map((i): LivePatch<Item> => {
        const previousRow = before[i]!;
        return {
          kind: "row-update",
          rowId: `r${i}`,
          previousRow,
          row: { ...previousRow, id: i === 4 ? "last" : `r${i + 1}` },
        };
      });
      for (const [k, i] of [2, 3, 4].entries()) {
        g.server.rows[i] = (patches[k] as { row: Item }).row;
      }
      await push(g, patches);
      const out = ["r3", "r4", "last"].filter((id) => !g.grid.isRowSelected(id));
      expect(out).toEqual([]);
      g.grid.destroy();
    });
  }

  it("deferred: an action while the new id waits gets the rows of the server, the one with it too", async () => {
    const g = await start({ live: deferredLive() });
    g.grid.selectAllMatching();
    g.grid.deselectRows(["r2"]);
    g.server.emit([change(g, "r2", { id: "real" })]);
    await g.clock.run(1_000);
    expect(g.grid.isRowSelected("r2")).toBe(false); // the row on screen has its mark until the apply
    const pending = materialiseSelection(g.grid, { limit: 100 });
    await g.clock.run(1_000);
    const result = await pending;
    expect(result.status === "ready" && result.rows.map(({ id }) => id)).toContain("real");
    g.grid.destroy();
  });

  it("the mark goes when the new id is told, also while an editor keeps the row on screen", async () => {
    const g = await start();
    const editor = edit(g.grid, "r2");
    g.grid.selectAllMatching();
    g.grid.deselectRows(["r2"]);
    g.server.emit([change(g, "r2", { id: "real" })]);
    await g.clock.run(1_000);
    expect(g.shown()[2]).toBe("r2");
    expect(g.grid.isRowSelected("r2")).toBe(true);
    editor.close();
    await g.clock.run(1_000);
    expect(g.shown()[2]).toBe("real");
    expect(g.grid.isRowSelected("real")).toBe(true);
    g.grid.destroy();
  });

  it("grouped: a ticked row that gets a new id and another group is recorded in neither", async () => {
    const g = await open(
      Array.from({ length: 40 }, (_, i) => ({ region: i < 20 ? "R0" : "R1" })),
      { groupBy: ["region"], maxPage: 500 },
      { selection: scopedSelection() },
    );
    g.grid.expandAllGroups();
    await g.clock.run(1_000);
    g.grid.selectRows(["r2"]);
    await g.clock.run(1_000);
    g.grid.collapseAllGroups();
    await g.clock.run(1_000);
    g.server.emit([change(g, "r2", { id: "real", region: "R1" })]);
    await g.clock.run(5_000);
    expect(g.grid.getSelection().include.size).toBe(0);
    g.grid.destroy();
  });
});

describe("the read for a new id", () => {
  const rowIdReads = (g: Opened, from: number) =>
    g.log.slice(from).filter(({ reason }) => (reason as { detail?: string }).detail === "row id");

  it("waits for the editor, and is made when the editing is taken off the grid", async () => {
    const g = await start();
    const editor = edit(g.grid, "r2");
    g.server.emit([change(g, "r2", { id: "real" })]);
    await g.clock.run(1_000);
    expect(g.shown()[2]).toBe("r2");
    editor.detach();
    await g.clock.run(3_000);
    expect(g.shown()[2]).toBe("real");
    g.grid.destroy();
  });

  it("is made once when the editor closes, and not at all after a refresh that had it", async () => {
    const g = await start();
    const editor = edit(g.grid, "r2");
    g.server.emit([change(g, "r2", { id: "real" })]);
    await g.clock.run(1_000);
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(1_000);
    expect(g.shown()[2]).toBe("real");
    const sent = g.log.length;
    editor.close();
    await g.clock.run(3_000);
    expect(g.log.length - sent).toBe(0);
    g.grid.destroy();
  });

  it("closing the editor of a grid that is gone or stopped asks for nothing", async () => {
    for (const end of ["destroy", "stop"] as const) {
      const g = await start();
      const editor = edit(g.grid, "r2");
      g.server.emit([change(g, "r2", { id: "real" })]);
      await g.clock.run(1_000);
      const sent = g.log.length;
      g.grid[end]();
      editor.close();
      await g.clock.run(3_000);
      expect(g.log.length - sent).toBe(0);
      if (end === "stop") g.grid.destroy();
    }
  });

  it("the same news again and again asks for nothing: the row is there under its new id", async () => {
    const g = await start();
    const patch = change(g, "r2", { id: "real" });
    g.server.emit([patch]);
    await g.clock.run(3_000);
    expect(g.shown()[2]).toBe("real");
    const sent = g.log.length;
    for (let i = 0; i < 10; i += 1) {
      g.server.emit([patch]);
      await g.clock.run(500);
    }
    expect(g.log.length - sent).toBe(0);
    g.grid.destroy();
  });

  it("many rows get new ids in a second: the first one is read at once, the rest a second later", async () => {
    const g = await start();
    const sent = g.log.length;
    for (let i = 0; i < 20; i += 1) {
      g.server.emit([change(g, `r${i}`, { id: `x${i}` })]);
      await g.clock.run(50);
    }
    expect(g.shown()).toContain("x0");
    await g.clock.run(3_000);
    // Once a second at most, as in a grouped view, and not as fast as this server answers.
    expect(rowIdReads(g, sent).length).toBeLessThanOrEqual(3);
    expect(g.shown().slice(0, 3)).toEqual(["x0", "x1", "x2"]);
    g.grid.destroy();
  });

  it("a server that keeps the old id a little longer is not asked again", async () => {
    const g = await start();
    const previousRow = g.server.rows[2]!;
    const sent = g.log.length;
    g.server.emit([
      { kind: "row-update", rowId: "r2", previousRow, row: { ...previousRow, id: "real" } },
    ]);
    await g.clock.run(10_000);
    expect(g.log.length - sent).toBe(1);
    expect(g.shown()[2]).toBe("r2");
    g.grid.destroy();
  });

  it("a read that fails is said, and the row stays until the next one", async () => {
    const g = await start();
    g.net.result = "error";
    g.server.emit([change(g, "r2", { id: "real" })]);
    await g.clock.run(3_000);
    expect(g.shown()[2]).toBe("r2");
    const { queryState } = g.grid.getSnapshot();
    expect(JSON.stringify(queryState)).toContain("HTTP 500");
    g.net.result = "ok";
    g.grid.retry();
    await g.clock.run(3_000);
    expect(g.shown()[2]).toBe("real");
    g.grid.destroy();
  });
});

describe("a new id, and what is on its way", () => {
  const taken = async (g: Opened): Promise<Item[]> => {
    const pending = materialiseSelection(g.grid, { limit: 100 });
    await g.clock.run(1_000);
    const result = await pending;
    return result.status === "ready" ? [...result.rows] : [];
  };

  // ADR-0024: a count is approximate while a change waits that can matter for it.
  for (const isTicked of [true, false]) {
    it(`deferred: ${isTicked ? "the count of ticked rows" : "the count of all but one"} is not exact while the new id of that row waits (INV-7)`, async () => {
      const g = await start({ live: deferredLive() });
      if (isTicked) g.grid.selectRows(["r2", "r3"]);
      else {
        g.grid.selectAllMatching();
        g.grid.deselectRows(["r2"]);
      }
      await g.clock.run(1_000);
      g.server.emit([change(g, "r2", { id: "real" })]);
      await g.clock.run(1_000);
      const { value, precision } = g.grid.getSelectionCount();
      // The action gets one row less, or one more.
      expect(value).not.toBe((await taken(g)).length);
      expect(precision).toBe("approximate");
      g.grid.destroy();
    });
  }

  // The answer has the rows with their new ids, and the old mark waits for the next apply.
  it("deferred, grouped: an id that is used again in the frame of an apply does not bring its tick (INV-6)", async () => {
    const g = await open(
      Array.from({ length: 12 }, () => ({})),
      { groupBy: ["region"], maxPage: 500 },
      { selection: scopedSelection(), live: deferredLive() },
    );
    g.grid.expandAllGroups();
    await g.clock.run(1_000);
    g.grid.selectRows(["r3"]);
    for (const observer of g.server.observers) observer.onInvalidate?.();
    await g.clock.run(100);
    void g.grid.applyPending();
    g.server.emit([remove(g, "r3"), change(g, "r4", { id: "r3" })]);
    await g.clock.run(3_000);
    expect(g.grid.getCellValue("r3", "n")).toBe(4); // the row that nobody ticked is on screen
    expect(g.grid.isRowSelected("r3")).toBe(false);
    expect((await taken(g)).map(({ n }) => n)).toEqual([]);
    g.grid.destroy();
  });

  // Nobody has seen the row: what the id is made of is asked of another one.
  for (const deferred of [false, true]) {
    const how = deferred ? ", deferred" : "";
    it(`a row that is not loaded and ticked, and a cell patch with its new id${how}: the next row with the old one has no tick, and the app hears of it (INV-6)`, async () => {
      const g = await start(deferred ? { live: deferredLive() } : {}, 10);
      const said: unknown[] = [];
      g.grid.events.selectionNarrowed.subscribe((event) => said.push(event));
      expect(g.grid.getRow("r50")).toBeUndefined();
      g.grid.selectRows(["r50", "r51"]); // as from a saved view
      await g.clock.run(1_000);
      const sent = g.log.length;
      change(g, "r50", { id: "real" });
      const cell = { field: "id", value: "real", previousValue: "r50" } as const;
      g.server.emit([{ kind: "cell-update", rowId: "r50", ...cell }]);
      await g.clock.run(1_000);
      if (deferred) await apply(g);
      else expect(g.log.length).toBe(sent);
      expect(said).toEqual([{ dropped: ["ids"], ids: ["r50"], reason: "new-id" }]);
      g.server.emit([change(g, "r3", { id: "r50" })]);
      await g.clock.run(3_000);
      if (deferred) await apply(g);
      expect(g.shown()[3]).toBe("r50");
      expect(g.grid.isRowSelected("r50")).toBe(false);
      expect([...g.grid.getSelection().include.keys()]).toEqual(["r51"]);
      g.grid.destroy();
    });
  }

  it("a row that is not loaded and ticked keeps its tick with every other value, whatever its id is made of", async () => {
    const ids: Record<string, (row: Item) => string> = {
      plain: (row) => row.id,
      "with a part that rows without it have not": (row) => `${row.region.toLowerCase()}:${row.id}`,
      "in another form": (row) => row.id.toUpperCase(),
    };
    for (const [how, getRowId] of Object.entries(ids)) {
      const g = await start({ getRowId }, 10);
      const id = getRowId(g.server.rows[50]!);
      g.grid.selectRows([id]);
      await g.clock.run(1_000);
      const tell = (field: keyof Item, value: unknown, previousValue: unknown): void =>
        g.server.emit([{ kind: "cell-update", rowId: id, field, value, previousValue } as never]);
      tell("v", 9, 0);
      tell("account", "A1", "A0");
      tell("id", "r50", "r50"); // the same id again
      await g.clock.run(1_000);
      expect(g.grid.isRowSelected(id), how).toBe(true);
      tell("id", "real", "r50");
      await g.clock.run(1_000);
      expect(g.grid.isRowSelected(id), how).toBe(false);
      g.grid.destroy();
    }
  });

  it("`getRowId` throws for a row that is made up: the push goes on, and the tick is gone only when the id reads the field", async () => {
    // An id in a nested field, and an app that checks it.
    const getRowId = ({ meta }: Item & { meta: { id: string } }): string => {
      if (!/^r\d+$/.test(meta.id)) throw new Error(`no id: ${meta.id}`);
      return meta.id;
    };
    const rows = Array.from({ length: 60 }, (_, i) => ({ meta: { id: `r${i}` } }));
    const g = await open(
      rows as Partial<Item>[],
      { maxPage: 10 },
      { selection: scopedSelection(), getRowId: getRowId as never },
    );
    const said: unknown[] = [];
    g.grid.events.selectionNarrowed.subscribe(({ ids, reason }) => said.push([ids, reason]));
    g.grid.selectRows(["r50", "r51", "r52"]);
    await g.clock.run(1_000);
    const tell = (rowId: string, field: string, value: unknown, previousValue: unknown) =>
      ({ kind: "cell-update", rowId, field, value, previousValue }) as never;
    g.server.emit([
      tell("r50", "v", 9, 0),
      tell("r50", "meta", null, null), // both throw, and nothing changed
      tell("r51", "meta", { id: "real" }, null), // both throw
      tell("r52", "meta", { id: "r99" }, { id: "r52" }),
      tell("r3", "v", 7, 0),
    ]);
    await g.clock.run(1_000);
    expect([...g.grid.getSelection().include.keys()]).toEqual(["r50"]);
    expect(said).toEqual([
      [["r51"], "new-id"],
      [["r52"], "new-id"],
    ]);
    expect(g.grid.getCellValue("r3", "v")).toBe(7);
    g.grid.destroy();
  });

  describe("rows that are objects of a class", () => {
    class WithMethod {
      constructor(
        readonly key: string,
        public v = 0,
      ) {}
      rowId(): string {
        return this.key;
      }
    }
    class WithGetter {
      constructor(
        readonly key: string,
        public v = 0,
      ) {}
      get id(): string {
        return this.key;
      }
    }
    class WithPrivate {
      readonly #key: string;
      constructor(
        readonly key: string,
        public v = 0,
      ) {
        this.#key = key;
      }
      rowId(): string {
        return this.#key;
      }
    }
    type AnyRow = { readonly key: string; v: number };
    const kinds: readonly [
      string,
      new (key: string) => AnyRow,
      (row: AnyRow) => string,
      /** The id of a copy can be asked for. */
      boolean,
    ][] = [
      ["a method", WithMethod, (row) => (row as WithMethod).rowId(), true],
      ["a getter", WithGetter, (row) => (row as WithGetter).id, true],
      ["a private field", WithPrivate, (row) => (row as WithPrivate).rowId(), false],
    ];
    for (const [what, Row, getRowId, canTell] of kinds) {
      for (const mark of ["ticked", "excluded"] as const) {
        it(`${what}: a row that is not loaded and ${mark} keeps its mark with a new value${canTell ? ", and only a new id takes it" : ""}`, async () => {
          const clock = new Clock();
          const rows = Array.from({ length: 1_000 }, (_, i) => new Row(`r${i}`));
          const observers = new Set<PatchObserver<AnyRow>>();
          const adapter: Adapter<AnyRow> = {
            capabilities: {
              ...defaultInMemoryCapabilities("offset"),
              pageSize: 10,
              maxPageSize: 10,
            },
            columns: [{ id: "v", field: "v", type: "number" }],
            getRows: async ({ range }) => {
              const from = range.kind === "offset" ? range.offset : 0;
              const page = rows.slice(from, from + range.limit);
              return { ok: true, value: { kind: "flat", rows: page, totalCount: rows.length } };
            },
            subscribe: (observer) => {
              observers.add(observer);
              return () => observers.delete(observer);
            },
          };
          const grid = createGrid<AnyRow>({
            adapter,
            getRowId,
            scheduler: clock,
            selection: scopedSelection(),
            initialViewport: { containerHeight: 384, rowHeight: 32 },
          });
          await clock.run(1_000);
          expect(grid.getRow("r900")).toBeUndefined();
          if (mark === "excluded") {
            grid.selectAllMatching();
            grid.deselectRows(["r900"]);
          } else grid.selectRows(["r900"]);
          const said: unknown[] = [];
          grid.events.selectionNarrowed.subscribe(({ ids }) => said.push(ids));
          const marks = () => {
            const { include, exclude } = grid.getSelection();
            return [...(mark === "ticked" ? include : exclude).keys()];
          };
          const cell = { kind: "cell-update", rowId: "r900" } as const;
          const push = (patch: object) => {
            for (const o of observers) o.onPatches?.([{ ...cell, ...patch } as never]);
          };
          push({ field: "v", value: 5, previousValue: 0 });
          push({ field: "key", value: "r900", previousValue: "r900" });
          await clock.run(1_000);
          expect(marks()).toEqual(["r900"]);
          expect(said).toEqual([]);
          push({ field: "key", value: "real", previousValue: "r900" });
          await clock.run(1_000);
          expect(marks()).toEqual(canTell ? [] : ["r900"]);
          expect(said).toEqual(canTell ? [["r900"]] : []);
          grid.destroy();
        });
      }
    }
  });

  it("before any row is here such a throw says nothing: the first rows tell", async () => {
    const g = await open(
      Array.from({ length: 60 }, (_, i) => ({ meta: { id: `r${i}` } }) as Partial<Item>),
      { maxPage: 10 },
    );
    // Two parts: a value of the one alone gives no id.
    const getRowId = (row: Item): string =>
      `${row.region.toLowerCase()}/${(row as Item & { meta: { id: string } }).meta.id}`;
    const grid = createGrid<Item>({
      adapter: g.connect(g.server),
      getRowId,
      scheduler: g.clock,
      selection: scopedSelection(),
      initialViewport: { containerHeight: 384, rowHeight: 32 },
    });
    const said: unknown[] = [];
    grid.events.selectionNarrowed.subscribe(({ ids }) => said.push(ids));
    grid.selectRows(["r0/r50", "r0/r51"]);
    await g.clock.run(50); // the first page is on its way
    expect(grid.getLoadedRowIds()).toEqual([]);
    const cell = { kind: "cell-update", rowId: "r0/r50" } as const;
    g.server.emit([
      { ...cell, field: "v", value: 9, previousValue: 0 },
      { ...cell, field: "meta", value: { id: "a" }, previousValue: { id: "r50" } } as never,
      { ...cell, rowId: "r0/r51", field: "v", value: 9, previousValue: 0 },
    ]);
    await g.clock.run(1_000);
    expect([...grid.getSelection().include.keys()]).toEqual(["r0/r51"]);
    expect(said).toEqual([["r0/r50"]]);
    grid.destroy();
    g.grid.destroy();
  });

  it("a row that is ticked while its new id waits for its editor leaves no tick behind (INV-7)", async () => {
    const g = await start();
    const editor = edit(g.grid, "r2");
    g.server.emit([change(g, "r2", { id: "real" })]);
    await g.clock.run(1_000);
    g.grid.selectRows(["r2"]);
    editor.close();
    await g.clock.run(5_000);
    expect(g.shown().filter((id) => g.grid.isRowSelected(id))).toEqual([]);
    expect(g.grid.getSelectionCount()).toEqual({ value: 0, precision: "exact" });
    g.grid.destroy();
  });

  // Each message was a read, for as long as the server went on: 100 here. A grouped view reads once a second.
  it("ten times a second the same news, from a server that still has the old id: it is not asked each time", async () => {
    const g = await start();
    g.net.ms = 30;
    const previousRow = g.server.rows[2]!;
    const row = { ...previousRow, id: "real" };
    const sent = g.log.length;
    for (let i = 0; i < 100; i += 1) {
      g.server.emit([{ kind: "row-update", rowId: "r2", previousRow, row }]);
      await g.clock.run(100);
    }
    expect(g.log.length - sent).toBeLessThanOrEqual(12);
    g.grid.destroy();
  });
});
