/** T-LV-60: a patch that says that it is the answer of the user's own save (`origin: "save"`). */
import { describe, expect, it } from "vitest";
import type { PatchObserver } from "./patch";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing";
import { deferredLive } from "./deferred-live";

interface Row {
  id: string;
  n: number;
  v: number;
  group: string;
}
const mount = async (isDeferred: boolean, isGrouped = false) => {
  const scheduler = createManualScheduler();
  const inner = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, n: i, v: 0, group: "a" })),
    columns: [
      { id: "n", field: "n", type: "number" },
      { id: "v", field: "v", type: "number" },
      { id: "group", field: "group", type: "string" },
    ],
    getRowId: ({ id }) => id,
  });
  let observer!: PatchObserver<Row>;
  let requests = 0;
  const grid = createGrid<Row>({
    adapter: {
      capabilities: inner.capabilities,
      columns: inner.columns!,
      getRows: (query) => ((requests += 1), inner.getRows(query)),
      getGroupChildren: (request) => ((requests += 1), inner.getGroupChildren(request)),
      subscribe: (own) => ((observer = own), () => {}),
    },
    getRowId: ({ id }) => id,
    scheduler,
    ...(isDeferred ? { live: deferredLive() } : {}),
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 12; i += 1) {
      scheduler.tick();
      await new Promise<void>((resolve) => void setImmediate(resolve));
    }
  };
  await settle();
  if (isGrouped) {
    grid.setGroupBy([{ field: "group" }]);
    grid.expandAllGroups();
    await settle();
  }
  requests = 0;
  const saved = (rowId: string, v: number): void =>
    observer.onPatches!([
      { kind: "cell-update", rowId, field: "v", value: v, previousValue: 0, origin: "save" },
    ]);
  const regroup = (rowId: string, value: string): void =>
    observer.onPatches!([
      { kind: "cell-update", rowId, field: "group", value, previousValue: "a", origin: "save" },
    ]);
  const other = (rowId: string, field: "n" | "v", value: number): void =>
    observer.onPatches!([{ kind: "cell-update", rowId, field, value, previousValue: 0 }]);
  return {
    grid,
    observer: () => observer,
    settle,
    saved,
    regroup,
    other,
    requests: () => requests,
  };
};

describe("T-LV-60 the answer of the user's own save", () => {
  it("is in the list at once, in both modes, and an invalidate does not drop it", async () => {
    for (const isDeferred of [false, true]) {
      const t = await mount(isDeferred);
      t.observer().onInvalidate!("elsewhere");
      t.saved("r1", 5);
      expect(t.grid.getRow("r1")?.v).toBe(5); // no frame has run
    }
  });

  it("comes after what was queued before it", async () => {
    const t = await mount(false);
    t.other("r1", "v", 3);
    t.saved("r1", 5);
    await t.settle();
    expect(t.grid.getRow("r1")?.v).toBe(5);
  });

  it("takes the waiting value of its field with it, and no other", async () => {
    const t = await mount(true);
    t.other("r1", "v", 3);
    t.other("r1", "n", 30);
    t.other("r2", "v", 4);
    await t.settle();
    expect(t.grid.getSnapshot().live?.pendingCount).toBe(3);
    t.saved("r1", 5);
    await t.settle();
    expect(t.grid.getRow("r1")).toMatchObject({ v: 5, n: 1 });
    expect(t.grid.getSnapshot().live?.pendingCount).toBe(2);
    t.other("r1", "v", 6); // after it
    void t.grid.applyPending();
    await t.settle();
    expect(t.grid.getRow("r1")).toMatchObject({ v: 6, n: 30 });
    expect(t.grid.getRow("r2")?.v).toBe(4);
  });

  it("takes the old value out of a whole row that waits; nothing waits when nothing is left", async () => {
    const t = await mount(true);
    const row: Row = { id: "r1", n: 1, v: 0, group: "a" };
    t.observer().onPatches!([
      { kind: "row-update", rowId: "r1", row: { ...row, v: 3, n: 30 }, previousRow: row },
    ]);
    t.saved("r1", 5);
    expect(t.grid.getSnapshot().live?.pendingCount).toBe(1);
    void t.grid.applyPending();
    await t.settle();
    expect(t.grid.getRow("r1")).toMatchObject({ v: 5, n: 30 });

    const only = await mount(true);
    only.observer().onPatches!([
      { kind: "row-update", rowId: "r1", row: { ...row, v: 3 }, previousRow: row },
    ]);
    only.saved("r1", 5);
    expect(only.grid.getSnapshot().live).toMatchObject({ stale: false, pendingCount: 0 });
  });

  it("a row whose delete waits has it when the delete cannot be applied in place", async () => {
    const t = await mount(true);
    const row: Row = { id: "r1", n: 1, v: 0, group: "a" };
    t.observer().onPatches!([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    t.saved("r1", 5);
    t.grid.setViewport({ scrollTop: 0 });
    await t.settle();
    expect(t.grid.getRow("r1")?.v).toBe(5);
    expect(t.grid.getSnapshot().live?.pendingCount).toBe(1);
  });

  it("grouped: a value that the view does not name asks for nothing", async () => {
    const t = await mount(true, true);
    t.saved("r1", 5);
    expect(t.grid.getRow("r1")?.v).toBe(5);
    await t.settle();
    expect(t.requests()).toBe(0);
    expect(t.grid.getSnapshot().live?.stale).toBe(false);
  });

  it("grouped: one that it names reads the groups again, but not while the changes of others wait", async () => {
    for (const isWaiting of [false, true]) {
      const t = await mount(true, true);
      if (isWaiting) t.other("r2", "v", 4);
      await t.settle();
      t.saved("r1", 5);
      t.regroup("r1", "b");
      await t.settle();
      expect(t.requests() > 0).toBe(!isWaiting);
      expect(t.grid.getSnapshot().live?.stale).toBe(isWaiting);
      if (isWaiting) expect(t.grid.getRow("r1")).toMatchObject({ v: 5, group: "b" });
      if (isWaiting) expect(t.grid.getRow("r2")?.v).toBe(0);
    }
  });

  it("a query that was undone before its answer does not turn it into a request", async () => {
    const t = await mount(false);
    t.grid.setSort([{ field: "v", direction: "asc" }]);
    t.grid.setSort([]);
    t.saved("r1", 5);
    expect(t.grid.getRow("r1")?.v).toBe(5);
  });
});
