/** T-BC-35: a live value shows in every copy of the row, also while a view is being read (INV-3). */
import { describe, expect, it } from "vitest";
import { open, type Item } from "./soak.harness";

type Grid = Awaited<ReturnType<typeof open>>;
type Kind = "cell-update" | "row-update";

const change = (g: Grid, v: number, kind: Kind): void => {
  const row = g.server.rows[2]!;
  const next = { ...row, v };
  g.server.rows = g.server.rows.map((r) => (r === row ? next : r));
  g.server.emit([
    kind === "cell-update"
      ? { kind, rowId: "r2", field: "v", value: v, previousValue: row.v }
      : { kind, rowId: "r2", row: next, previousRow: row },
  ]);
};

/** What the cells of r2 say, at every publication and row notice from now on while it is on screen. */
const watch = (g: Grid): (() => unknown[]) => {
  const seen = new Set<unknown>();
  const look = (): void => {
    const row = g.grid.getSnapshot().rows.find(({ rowId }) => rowId === "r2");
    if (row?.kind !== "data") return;
    seen.add((g.grid.getRow("r2") as Item | undefined)?.v ?? "nothing");
  };
  g.grid.subscribe(look);
  g.grid.subscribeRow("r2", look);
  return () => {
    look();
    return [...seen];
  };
};

const opened = async (groupBy: ["region"] | []): Promise<Grid> => {
  const g = await open(
    Array.from({ length: 8 }, () => ({})),
    { groupBy },
  );
  for (const id of groupBy.length > 0 ? [...g.shown()] : []) g.grid.toggleGroup(id!);
  await g.clock.run(1000);
  return g;
};
const byRegion = [{ field: "region" }] as const;

describe.each<Kind>(["cell-update", "row-update"])("T-BC-35 a live %s", (kind) => {
  it("shows in an open group before the groups are read again", async () => {
    const g = await opened(["region"]);
    change(g, 7, kind);
    await g.clock.run(20); // the next frame applies it; the answer takes longer
    const seen = watch(g);
    expect(seen()).toEqual([7]);
    await g.clock.run(2000);
    expect(seen()).toEqual([7]);
    expect(g.problems()).toEqual([]);
  });

  it("shows in the rows that stay on screen when it was still queued at the grouping", async () => {
    const g = await opened([]);
    change(g, 7, kind);
    g.grid.setGroupBy(byRegion);
    const seen = watch(g);
    expect(seen()).toEqual([7]);
  });

  it("shows in the rows that stay on screen when it comes while the groups are read", async () => {
    const g = await opened([]);
    g.grid.setGroupBy(byRegion);
    await g.clock.run(5);
    change(g, 7, kind);
    await g.clock.run(20);
    expect(g.grid.getSnapshot().queryState.kind).toBe("refreshing");
    expect(watch(g)()).toEqual([7]);
  });

  it("shows in the rows that stay on screen when it comes during a refresh", async () => {
    const g = await opened([]);
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(5);
    change(g, 7, kind);
    await g.clock.run(20);
    expect(g.grid.getSnapshot().queryState.kind).toBe("refreshing");
    const seen = watch(g);
    expect(seen()).toEqual([7]);
    await g.clock.run(2000);
    expect(seen()).toEqual([7]);
  });

  it("shows in the rows of a group that stay on screen when the query changes before the groups were read again", async () => {
    for (const next of ["sort", "ungroup"] as const) {
      const g = await opened(["region"]);
      change(g, 7, kind);
      await g.clock.run(20); // applied; the groups are still being read
      const seen = watch(g);
      if (next === "sort") g.grid.setSort([{ field: "n", direction: "desc" }]);
      else g.grid.setGroupBy([]);
      await g.clock.run(2000);
      expect(seen(), next).toEqual([7]);
    }
  });

  it("shows in the rows kept for an undone sort or grouping", async () => {
    for (const undo of ["sort", "group"] as const) {
      const g = await opened([]);
      if (undo === "sort") g.grid.setSort([{ field: "n", direction: "desc" }]);
      else g.grid.setGroupBy(byRegion);
      await g.clock.run(1000);
      change(g, 7, kind);
      await g.clock.run(1000);
      const seen = watch(g);
      if (undo === "sort") g.grid.setSort(undefined);
      else g.grid.setGroupBy([]);
      await g.clock.run(2000);
      expect(seen(), undo).toEqual([7]);
    }
  });
});
