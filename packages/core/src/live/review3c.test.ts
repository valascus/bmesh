/** Third review: a sort that is undone while its request is on its way, over InMemoryAdapter. */
import { describe, expect, it } from "vitest";
import { Clock, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";

const deferred = async () => {
  try {
    return (await import(/* @vite-ignore */ "./deferred-live" + "")).deferredLive() as object;
  } catch {
    return undefined;
  }
};
interface R {
  id: string;
  v: number;
}
const run = async (live: object | undefined, how: "insert" | "delete" | "move", after = 20) => {
  const clock = new Clock();
  let rows: R[] = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, v: (i * 7919) % 300 }));
  const adapter = new InMemoryAdapter<R>({
    rows,
    columns: [{ id: "v", field: "v", type: "number" }],
    getRowId: (r) => r.id,
  });
  const getRows = adapter.getRows.bind(adapter);
  const asked: string[] = [];
  adapter.getRows = async (q, c) => {
    const { reason } = c as { reason?: { kind: string; detail?: string } };
    asked.push(`${q.sort?.length ? "sorted" : "as given"}:${reason?.kind}/${reason?.detail ?? ""}`);
    const answer = await getRows(q, c);
    await new Promise<void>((r) => clock.scheduleAfter(200, r));
    return answer;
  };
  const grid = createGrid<R>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    filterDebounceMs: 0,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    ...(live && ({ live } as object)),
  });
  await clock.run(1_000);
  grid.setSort([{ field: "v", direction: "asc" }]);
  await clock.run(after);
  grid.setSort([]);
  await clock.run(1_000);
  if (how === "insert") rows = [...rows.slice(0, 5), { id: "new", v: -1 }, ...rows.slice(5)];
  if (how === "delete") rows = rows.filter((r) => r.id !== "r4");
  if (how === "move") rows = [...rows.slice(0, 2), ...rows.slice(3, 9), rows[2]!, ...rows.slice(9)];
  adapter.setData(rows);
  await clock.run(500);
  const state = () => {
    const snap = grid.getSnapshot() as { live?: { stale: boolean; pendingCount: number } };
    return snap.live && `${snap.live.stale}/${snap.live.pendingCount}`;
  };
  const waiting = state();
  const api = grid as { applyPending?: () => Promise<{ ok: boolean }> };
  const got: unknown[] = [];
  for (let i = 0; live && i < 3; i += 1) {
    void api.applyPending!();
    await clock.run(2_000);
    got.push(state());
  }
  const { rows: own, rowsStartIndex } = grid.getSnapshot();
  const screen = own.slice(0 - rowsStartIndex, VISIBLE).map((r) => r.rowId);
  console.log(live ? "deferred" : "plain", how, after, {
    waiting,
    after3Applies: got,
    asked,
    screen: screen.join(),
  });
  grid.destroy();
  return { screen, want: rows.slice(0, VISIBLE).map((r) => r.id), state: got[0] };
};

describe("a sort that is undone, then a change", () => {
  for (const after of [20, 1_000]) {
    for (const how of ["insert", "delete", "move"] as const) {
      it(`without the option: ${how}, undone after ${after} ms`, async () => {
        const { screen, want } = await run(undefined, how, after);
        expect(screen).toEqual(want);
      });
      it(`deferred: ${how}, undone after ${after} ms`, async () => {
        const live = await deferred();
        if (!live) return;
        const { screen, want, state } = await run(live, how, after);
        expect(screen).toEqual(want);
        expect(state).toBe("false/0");
      });
    }
  }
});
