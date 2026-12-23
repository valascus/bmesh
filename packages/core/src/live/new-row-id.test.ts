/**
 * A row of a flat list gets another id, such as the one that the server gave to a new item. It stays in
 * its place, so nothing has to be read; for what goes by ids it is another row.
 */
import { describe, expect, it } from "vitest";
import { open, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { scopedSelection } from "../selection/selection-store";
import { deferredLive } from "./deferred-live";
import type { LivePatch } from "./patch";

type Opened = Awaited<ReturnType<typeof open>>;
const start = (options: Partial<CreateGridOptions<Item>> = {}): Promise<Opened> =>
  open(
    Array.from({ length: 60 }, () => ({})),
    {},
    { selection: scopedSelection(), ...options },
  );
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
      it(`${how}${deferred ? ", deferred" : ""}: shows the new id and value in its place, without a request`, async () => {
        const g = await start(deferred ? { live: deferredLive() } : {});
        const dropped: string[] = [];
        g.grid.events.diagnostic.subscribe(({ kind }) => dropped.push(kind));
        const sent = g.log.length;
        g.server.emit(patchesOf(g));
        await g.clock.run(100);
        if (deferred) {
          expect(top(g)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
          await g.grid.applyPending();
        }
        expect(top(g)).toEqual(["r0", "r1", "real", "r3", "r4"]);
        expect(g.grid.getCellValue("real", "v")).toBe(7);
        expect(g.grid.getCellValue("r2", "v")).toBeUndefined();
        await g.clock.run(2_000);
        expect(g.log).toHaveLength(sent);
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

  it("the old id leaves the selection", async () => {
    const g = await start();
    g.grid.selectRows(["r2", "r3"]);
    g.server.emit(patches["a row patch"]!(g));
    await g.clock.run(100);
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
