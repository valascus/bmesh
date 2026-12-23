/**
 * A row of a flat list gets another id, such as the one that the server gave to a new item. That is a
 * change of the list and no new value: the list is read again, once, with the reason "row id".
 */
import { describe, expect, it } from "vitest";
import { open, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import type { RowRemovedEvent } from "../interaction/track-open-row";
import { trackOpenRow } from "../interaction/track-open-row";
import { keepOnTop } from "../rows/keep-on-top";
import { scopedSelection } from "../selection/selection-store";
import { deferredLive } from "./deferred-live";
import type { LivePatch } from "./patch";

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

  it("a ticked row stays ticked, under its new id", async () => {
    const g = await start();
    g.grid.selectRows(["r2", "r3"]);
    g.server.emit(patches["a row patch"]!(g));
    await g.clock.run(1_000);
    expect([...g.grid.getSelection().include.keys()].sort()).toEqual(["r3", "real"]);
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

  // An action on "all but this one" would take the row that the user left out.
  it("a row that was taken out of a select-all stays out", async () => {
    const g = await start();
    g.grid.selectAllMatching();
    g.grid.deselectRows(["r2"]);
    await g.clock.run(1_000);
    expect(g.grid.getSelectionCount().value).toBe(59);
    g.server.emit([change(g, "r2", { id: "real" })]);
    await g.clock.run(3_000);
    expect(g.grid.isRowSelected("real")).toBe(false);
    expect(g.grid.getSelectionCount().value).toBe(59);
    g.grid.destroy();
  });

  // The selection hears each change once and in order, also when the queue is dropped with the frame.
  for (const how of ["apply", "deferred", "grouped", "an invalidate in the same frame"] as const) {
    it(`${how}: what was left out goes with its id through a swap`, async () => {
      const g = await start(how === "deferred" ? { live: deferredLive() } : {});
      if (how === "grouped") {
        g.grid.setGroupBy([{ field: "region" }]);
        g.grid.expandAllGroups();
        await g.clock.run(1_000);
      }
      g.grid.selectAllMatching();
      g.grid.deselectRows(["r2"]);
      await g.clock.run(1_000);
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
      expect(out()).toEqual(["r4"]);
      await g.clock.run(3_000);
      expect(g.grid.getSelectionCount().value).toBe(59);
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
