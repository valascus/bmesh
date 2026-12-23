/** The deferred live mode over `InMemoryAdapter`: random queries while changes wait, and the ways out of every state. */
import { describe, expect, it } from "vitest";
import { Clock, open, prng, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { querySurface } from "../query/query-surface";
import { materialiseSelection } from "../selection/materialise";
import { scopedSelection } from "../selection/selection-store";
import { createManualScheduler } from "../testing";
import { deferredLive } from "./deferred-live";
import type { LivePatch, PatchObserver } from "./patch";

interface R {
  id: string;
  name: string;
  v: number;
}
const above = (value: number) =>
  ({ kind: "predicate", predicate: { field: "v", type: "number", op: "gt", value } }) as never;

const setup = (
  seed: number,
  ms: number,
  cursor = false,
  extra: Partial<CreateGridOptions<R>> = {},
) => {
  const rand = prng(seed);
  const int = (n: number) => Math.floor(rand() * n);
  const clock = new Clock();
  let born = 0;
  const born1 = (): R => ({ id: `x${(born += 1)}`, name: rand() < 0.5 ? "ab" : "cd", v: rand() });
  const s = { rows: Array.from({ length: 300 }, born1), asked: 0, last: "", fail: false };
  const adapter = new InMemoryAdapter<R>({
    rows: s.rows,
    columns: [
      { id: "name", field: "name", type: "string" },
      { id: "v", field: "v", type: "number" },
    ],
    getRowId: (r) => r.id,
    ...(cursor ? { capabilities: { pagination: "cursor" as const } } : {}),
  });
  const getRows = adapter.getRows.bind(adapter);
  adapter.getRows = async (q, c) => {
    s.asked += 1;
    if (c?.reason?.kind !== "aux") {
      s.last = JSON.stringify([q.filter, q.sort, q.search?.text]);
    }
    const early = rand() < 0.5 ? await getRows(q, c) : undefined;
    await new Promise<void>((r) => clock.scheduleAfter(1 + int(ms), r));
    if (s.fail) return { ok: false, error: { kind: "network", message: "500" } } as never;
    return early ?? getRows(q, c);
  };
  const grid = createGrid<R>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    filterDebounceMs: 150,
    querySurface: querySurface(),
    selection: scopedSelection(),
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    blockCache: { blockSize: 20 },
    prefetchRows: 20,
    overscanRows: 5,
    live: deferredLive(),
    ...extra,
  });
  const change = () => {
    const next = [...s.rows];
    for (let k = 1 + int(3); k > 0; k -= 1) {
      const at = int(next.length);
      const what = rand();
      if (what < 0.3) next.splice(at, 0, born1());
      else if (what < 0.55) next.splice(at, 1);
      else if (what < 0.8) next[at] = { ...next[at]!, v: rand() };
      else next.splice(int(next.length), 0, ...next.splice(at, 1));
    }
    s.rows = next;
    adapter.setData(next);
  };
  return { s, grid, clock, adapter, rand, int, change };
};
const screenOf = (grid: ReturnType<typeof setup>["grid"]): string[] => {
  const { rows, rowsStartIndex, viewport } = grid.getSnapshot();
  const first = Math.floor(viewport.scrollTop / ROW) - rowsStartIndex;
  return rows
    .slice(first, first + VISIBLE)
    .map((r) =>
      r.kind === "placeholder" ? `(${r.state})` : `${r.rowId}=${grid.getCellValue(r.rowId, "v")}`,
    );
};

describe("T-LV-44 T-LV-45 random queries while changes wait", () => {
  for (const cursor of [false, true]) {
    it(
      cursor ? "cursor" : "offset",
      async () => {
        const [from, to] = (process.env.SOAK_SEEDS ?? "1-60").split("-").map(Number) as [
          number,
          number,
        ];
        const failures: string[] = [];
        for (let seed = from; seed <= to; seed += 1) {
          const { s, grid, clock, rand, int, change } = setup(seed, 200, cursor);
          const q = { text: "", over: undefined as number | undefined, slot: false, sort: false };
          const list = () => {
            let l = s.rows.filter(
              (r) =>
                (q.text === "" || r.name.includes(q.text)) &&
                (q.over === undefined || r.v > q.over) &&
                (!q.slot || r.v > 0.1),
            );
            if (q.sort) l = [...l].sort((a, b) => a.v - b.v);
            return l;
          };
          await clock.run(2_000);
          const trace: string[] = [];
          for (let step = 0; step < 40; step += 1) {
            const what = rand();
            if (what < 0.35) {
              trace.push(`change (adapter asked last: ${s.last})`);
              change();
            } else if (what < 0.5) {
              q.text = ["", "a", "cd"][int(3)]!;
              trace.push(`search ${q.text}`);
              grid.setSearch(q.text);
            } else if (what < 0.6) {
              q.over = rand() < 0.4 ? undefined : int(6) / 10;
              trace.push(`filter ${q.over}`);
              grid.setFilter(q.over === undefined ? undefined : above(q.over), {
                debounce: rand() < 0.5,
              });
            } else if (what < 0.66) {
              q.slot = !q.slot;
              trace.push("slot");
              grid.setFilterSlot("scope", q.slot ? above(0.1) : undefined);
            } else if (what < 0.72) {
              q.sort = !q.sort;
              trace.push("sort");
              grid.setSort(q.sort ? [{ field: "v", direction: "asc" }] : []);
            } else if (what < 0.82) {
              trace.push("scroll");
              grid.setViewport({ scrollTop: int(Math.max(1, list().length - VISIBLE)) * ROW });
            } else if (what < 0.92) {
              trace.push("apply");
              void grid.applyPending();
            } else {
              trace.push("refresh");
              grid.refresh();
            }
            if (rand() < 0.6) await clock.run(int(250));
            else {
              await clock.run(3_000);
              if (rand() < 0.5) continue;
              trace.push("APPLY");
              void grid.applyPending();
              await clock.run(3_000);
              const { live } = grid.getSnapshot();
              const first = Math.floor(grid.getScroll().top / ROW);
              const want = list()
                .slice(first, first + VISIBLE)
                .map((r) => `${r.id}=${r.v}`);
              const got = screenOf(grid);
              const size = grid._displayRows().size();
              if (
                live!.stale ||
                live!.pendingCount ||
                JSON.stringify(got) !== JSON.stringify(want) ||
                (!cursor && size !== list().length)
              ) {
                failures.push(
                  `seed ${seed} step ${step} at ${first} size ${size}/${list().length} ${JSON.stringify(live)}\n ${trace.slice(-9).join("; ")}\n got ${got.slice(0, 5)}\n want ${want.slice(0, 5)}`,
                );
                break;
              }
            }
          }
          grid.destroy();
        }
        expect(failures.slice(0, 8).join("\n")).toBe("");
      },
      60_000,
    );
  }
});

// ─── Recovery ─────────────────────────────────────────────────────────────────
type G = Awaited<ReturnType<typeof open>>;
const order = (g: G) => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const insert = (g: G, id: string, pos: number): LivePatch<Item> => {
  const row: Item = { id, region: "R0", account: "A0", desk: null, n: 0, v: 0, pos };
  g.server.rows.push(row);
  return { kind: "row-insert", rowId: id, row, index: order(g).indexOf(row) };
};
const remove = (g: G, id: string): LivePatch<Item> => {
  const index = order(g).findIndex((r) => r.id === id);
  const row = order(g)[index]!;
  g.server.rows = g.server.rows.filter((r) => r !== row);
  return { kind: "row-delete", rowId: id, row, index };
};
const states: Record<string, (g: G) => Promise<void>> = {
  patches: async (g) =>
    g.server.emit([insert(g, "a", 2.5), remove(g, "r60"), insert(g, "b", 90.5)]),
  invalidate: async (g) => {
    insert(g, "a", 2.5);
    for (const o of g.server.observers) o.onInvalidate?.("x");
  },
  marked: async (g) => {
    remove(g, "r55");
    g.grid.markStale();
  },
  "failed apply": async (g) => {
    await states.invalidate!(g);
    g.net.result = "error";
    void g.grid.applyPending();
    await g.clock.run(1_000);
    g.net.result = "ok";
  },
  "newer list": async (g) => {
    await states.invalidate!(g);
    await g.scroll(150);
  },
  "failed newer list": async (g) => {
    await states.invalidate!(g);
    g.net.result = "error";
    await g.scroll(150);
    g.net.result = "ok";
  },
  "untold change": async (g) => {
    remove(g, "r55");
    remove(g, "r3");
    await g.scroll(150);
  },
  contradiction: async (g) => {
    const patch = remove(g, "r55") as { index: number };
    g.server.emit([{ ...patch, index: patch.index + 7 } as never, insert(g, "c", 3.5)]);
    await g.scroll(150);
  },
  "failed refresh": async (g) => {
    await states.patches!(g);
    g.net.result = "error";
    g.grid.refresh();
    await g.clock.run(1_000);
    g.net.result = "ok";
  },
};
const recoveries: Record<string, (g: G) => void> = {
  applyPending: (g) => void g.grid.applyPending(),
  refresh: (g) => void g.grid.refresh(),
  "refresh reset": (g) => void g.grid.refresh({ mode: "reset" }),
  retry: (g) => {
    g.grid.retry();
    void g.grid.applyPending();
  },
  "a new sort": (g) => void g.grid.setSort([{ field: "pos" as never, direction: "asc" }]),
  "stop and start": (g) => {
    g.grid.stop();
    g.grid.start();
  },
};
const views: Record<string, Parameters<typeof open>[1]> = {
  offset: { maxPage: 20 },
  cursor: { maxPage: 20, pagination: "cursor" },
  "no count": { maxPage: 20, count: "none" },
  grouped: { maxPage: 20, groupBy: ["region"] },
};
describe("T-LV-48 recovery: the server's list, the mark off, nothing waits", () => {
  for (const [view, config] of Object.entries(views)) {
    it(
      view,
      async () => {
        const bad: string[] = [];
        for (const [state, reach] of Object.entries(states)) {
          // No page has told the grid of it there (ADR-0024, "What cannot be detected").
          if (view === "cursor" && state === "untold change") continue;
          for (const [how, recover] of Object.entries(recoveries)) {
            const g = await open(
              Array.from({ length: 200 }, () => ({})),
              config,
              {
                live: deferredLive(),
                selection: scopedSelection(),
              },
            );
            const off = view === "grouped" ? 1 : 0;
            if (off) g.grid.toggleGroup(g.grid.getSnapshot().rows[0]!.rowId);
            await g.clock.run(1_000);
            await g.scroll(50);
            await reach(g);
            await g.clock.run(1_000);
            const was = g.grid.getSnapshot().live!;
            recover(g);
            await g.clock.run(4_000);
            const { live, rows, rowsStartIndex, viewport } = g.grid.getSnapshot();
            const first = Math.floor(viewport.scrollTop / ROW);
            const got = rows
              .slice(first - rowsStartIndex, first - rowsStartIndex + VISIBLE)
              .map((r) =>
                r.kind === "placeholder" ? `(${r.state})` : r.kind === "group" ? "group" : r.rowId,
              );
            const all = [...(off ? ["group"] : []), ...order(g).map((r) => r.id)];
            const want = all.slice(first, first + VISIBLE);
            if (
              live!.stale ||
              live!.pendingCount > 0 ||
              JSON.stringify(got) !== JSON.stringify(want)
            ) {
              bad.push(
                `${state} (${was.reason}, ${was.pendingCount}) -> ${how}: ${JSON.stringify(live)} at ${first} got ${got.slice(0, 4)} want ${want.slice(0, 4)}`,
              );
            }
            g.grid.destroy();
          }
        }
        expect(bad).toEqual([]);
      },
      60_000,
    );
  }
});

describe("T-LV-43 select-all and a filter, while the value that the filter names waits", () => {
  it("the count is not said to be exact when an action gets other rows", async () => {
    const { s, grid, clock, adapter } = setup(3, 5);
    await clock.run(1_000);
    grid.setFilter(above(0.5));
    await clock.run(1_000);
    grid.selectAllMatching();
    await clock.run(1_000);
    s.rows = s.rows.map((r, i) => (i < 40 ? { ...r, v: 0.9 } : r));
    adapter.setData(s.rows);
    await clock.run(1_000);
    const count = grid.getSelectionCount();
    const pending = materialiseSelection(grid, { limit: 1_000 });
    await clock.run(2_000);
    const result = await pending;
    const got = result.status === "ready" ? result.rows.length : -1;
    expect(count.precision === "exact" && count.value !== got).toBe(false);
    grid.destroy();
  });
});

describe("T-LV-61 a refresh of a list that could not be read, while a value waits", () => {
  it("does not end with the error of before, while its own request is out", async () => {
    const scheduler = createManualScheduler();
    const rows = Array.from({ length: 3 }, (_, i): R => ({ id: `r${i}`, name: "ab", v: 1 }));
    const inner = new InMemoryAdapter<R>({
      rows,
      columns: [{ id: "v", field: "v", type: "number" }],
      getRowId: (r) => r.id,
    });
    let observer!: PatchObserver<R>;
    let isDown = true;
    const down = { ok: false, error: { kind: "network", message: "500" } } as never;
    const adapter = () => ({
      capabilities: inner.capabilities,
      columns: inner.columns!,
      getRows: (query: Parameters<typeof inner.getRows>[0]) =>
        isDown ? Promise.resolve(down) : inner.getRows(query),
      subscribe: (own: PatchObserver<R>) => ((observer = own), () => {}),
    });
    const grid = createGrid<R>({
      adapter: adapter(),
      getRowId: (r) => r.id,
      scheduler,
      live: deferredLive(),
    });
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 12; i += 1) {
        scheduler.tick(); // the frame comes before the answer
        await Clock.drain();
      }
    };
    await settle();
    grid.stop();
    grid.setAdapter(adapter());
    grid.start();
    await settle();
    expect(grid.getSnapshot().queryState.kind).toBe("error");
    inner.setData(rows.map((row) => (row.id === "r1" ? { ...row, v: 9 } : row)));
    observer.onPatches!([
      { kind: "cell-update", rowId: "r1", field: "v", value: 9, previousValue: 1 },
    ]);
    isDown = false;
    grid.refresh();
    await settle();
    const { stale, pendingCount } = grid.getSnapshot().live!;
    expect({ v: grid.getRow("r1")?.v, stale, pendingCount }).toEqual({
      v: 9,
      stale: false,
      pendingCount: 0,
    });
    grid.destroy();
  });
});
