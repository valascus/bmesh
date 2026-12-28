/**
 * Soak of the deferred live mode over the real `InMemoryAdapter`: its patches, its answers. While
 * changes wait the list is the one of when the first came; after an apply it is the adapter's.
 * `SOAK_SEEDS=1-60` and `SOAK_STEPS` as in `fetch/soak.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { Clock, prng, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "./deferred-live";
import { internalOf } from "../grid/internal-grid-api";

interface Row {
  id: string;
  n: number;
  v: number;
}
type View = "as given" | "sorted" | "cursor";

const run = async (
  view: View,
  seed: number,
  steps: number,
  more = false,
): Promise<string | undefined> => {
  const rand = prng(seed);
  const int = (n: number): number => Math.floor(rand() * n);
  const clock = new Clock();
  let version = 0;
  let born = 0;
  let rows: Row[] = Array.from({ length: 100 + int(500) }, () => ({
    id: `r${(born += 1)}`,
    n: rand(),
    v: 0,
  }));
  const memory = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "n", field: "n", type: "number" },
      { id: "v", field: "v", type: "number" },
    ],
    getRowId: (row) => row.id,
    ...(view === "cursor" ? { capabilities: { pagination: "cursor" as const } } : {}),
  });
  let newerLists = 0;
  let open = 0;
  const adapter: Adapter<Row> = {
    capabilities: { ...memory.capabilities, maxPageSize: 40, pageSize: 20 },
    columns: memory.columns,
    subscribe: (observer) => memory.subscribe(observer),
    async getRows(query, ctx) {
      if (ctx?.reason?.kind === "invalidate" && ctx.reason.detail === "newer-list") newerLists += 1;
      open += 1;
      const early = rand() < 0.5 ? memory.getRows(query, {}) : undefined;
      await new Promise<void>((resolve) => clock.scheduleAfter(5 + int(200), resolve));
      open -= 1;
      return early ?? memory.getRows(query, {});
    },
  };
  const grid = createGrid<Row>({
    adapter,
    getRowId: (row) => row.id,
    scheduler: clock,
    rowHeight: ROW,
    prefetchRows: 20,
    overscanRows: 5,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    blockCache: { blockSize: 20, maxBlocks: 14 },
    live: deferredLive(),
  });
  const warnings: string[] = [];
  grid.diagnostics.subscribeWarnings((warning) => {
    if (warning.kind === "contradicting-patches") warnings.push(warning.message);
  });
  if (view === "sorted") grid.setSort([{ field: "n", direction: "asc" }]);
  const now = (): Row[] => (view === "sorted" ? [...rows].sort((a, b) => a.n - b.n) : rows);
  const rest = async (): Promise<void> => {
    // Twice in a row: between two steps of a walk nothing is open for a moment.
    let idle = 0;
    for (let i = 0; i < 40; i += 1) {
      await clock.run(250);
      // A browser never leaves its scroller past the end: a cursor view can be shorter again.
      const end = Math.max(0, internalOf(grid)._displayRows().size() - VISIBLE);
      if (more && grid.getScroll().top > end * ROW) grid.setViewport({ scrollTop: end * ROW });
      else if (open > 0) idle = 0;
      else if ((idle += 1) > (more ? 1 : 0)) break;
    }
    await clock.run(50);
  };
  let failure: string | undefined;
  let list: Row[] = now();
  let lists = 0;
  const compare = (when: string): void => {
    const { rows: shown, rowsStartIndex, viewport, live, queryState } = grid.getSnapshot();
    if (warnings.length > 0) failure ??= `${when}: ${warnings[0]}`;
    if (queryState.kind !== "success") failure ??= `${when}: ${queryState.kind}`;
    if (newerLists !== lists) return; // the rows are those of a newer list, and the mark says so
    const first = Math.floor(viewport.scrollTop / ROW);
    const count = Math.min(VISIBLE, list.length - first);
    const own = shown.slice(first - rowsStartIndex, first - rowsStartIndex + VISIBLE);
    if (own.length < count) failure ??= `${when}: ${own.length} rows of ${count} at ${first}`;
    own.forEach((row, i) => {
      const want = list[first + i];
      const is = `${row.rowId}=${String(grid.getCellValue(row.rowId, "v"))}`;
      if (is !== `${want?.id}=${want?.v}`) {
        failure ??= `${when}: ${is} at ${first + i}, the list has ${want?.id}=${want?.v} (${live!.pendingCount} wait)`;
      }
    });
    if (view !== "cursor" && internalOf(grid)._displayRows().size() !== Math.max(list.length, 0)) {
      failure ??= `${when}: size ${internalOf(grid)._displayRows().size()}, the list has ${list.length}`;
    }
  };
  const change = (): void => {
    const next = [...now()];
    const near = Math.floor(grid.getScroll().top / ROW);
    for (let left = 1 + int(4); left > 0; left -= 1) {
      const at = rand() < 0.6 ? Math.min(next.length, near + int(60)) : int(next.length + 1);
      const between = (i: number): number => ((next[i - 1]?.n ?? 0) + (next[i]?.n ?? 1)) / 2;
      const kind = rand();
      if (kind < 0.35) next.splice(at, 0, { id: `r${(born += 1)}`, n: between(at), v: 0 });
      else if (at >= next.length || next.length < 40) continue;
      else if (kind < 0.6) next.splice(at, 1);
      else if (kind < 0.8) next[at] = { ...next[at]!, v: (version += 1) };
      else {
        const [row] = next.splice(at, 1) as [Row];
        const to = int(next.length + 1);
        next.splice(to, 0, { ...row, n: between(to) });
      }
    }
    rows = next;
    memory.setData(rows);
  };
  /** The list is the adapter's from here on. */
  const adopt = (): void => {
    list = now();
    lists = newerLists;
  };

  await rest();
  compare("at first");
  /** Nothing was on its way before this step, nor about to be asked for. */
  let rested = true;
  for (let step = 0; step < steps && failure === undefined; step += 1) {
    const later = more && rand() < 0.12;
    if (later) {
      // A sort that is taken back before its answer; an apply soon after one, with a scroll between.
      const undone = rand() < 0.5;
      if (undone) {
        const { sort = [] } = grid.getState();
        grid.setSort(sort.length > 0 ? [] : [{ field: "v", direction: "desc" }]);
        await clock.run(int(60));
        grid.setSort(sort);
        await clock.run(int(300));
        change();
      } else {
        void grid.applyPending();
        await clock.run(int(100));
        change();
        for (let k = 1 + int(2); k > 0; k -= 1) {
          grid.setViewport({ scrollTop: int(Math.max(1, now().length - VISIBLE)) * ROW });
          await clock.run(int(60));
        }
      }
      void grid.applyPending();
      await rest();
      const what_ = `step ${step} ${undone ? "undone sort" : "two applies"}`;
      // The second one is the first one while that reads (DV-08-19): what came between waits then.
      const { stale, pendingCount } = grid.getSnapshot().live!;
      // A change in the middle of a cursor walk can leave a page that has no certain place: marked.
      if (stale && pendingCount === 0 && view !== "cursor")
        failure ??= `${what_}: stale, and nothing waits`;
      if (stale) {
        void grid.applyPending();
        await rest();
      }
      if (grid.getSnapshot().live!.stale) failure ??= `${what_}: still stale`;
      adopt();
      compare(what_);
      continue;
    }
    const what = rand();
    let name = "scroll";
    if (what < 0.45) change();
    else if (what < 0.8) {
      const top = Math.floor(grid.getScroll().top / ROW);
      const to = rand() < 0.7 ? top + int(60) - 28 : int(list.length);
      grid.setViewport({ scrollTop: Math.max(0, Math.min(to, list.length - VISIBLE)) * ROW });
    } else if (what < 0.94) {
      name = "apply";
      const done = grid.applyPending();
      if (!grid.getSnapshot().live!.stale) {
        adopt();
        if (rested) compare(`step ${step} at once`);
      }
      if (rand() < 0.3) {
        // In place: what comes right after it waits again.
        const inPlace = !grid.getSnapshot().live!.stale;
        if (inPlace) adopt();
        await clock.run(int(60));
        if (inPlace) change();
        else await rest();
      } else await rest();
      const result = await done;
      if (!result.ok) failure ??= `apply: ${result.error.message}`;
      if (!grid.getSnapshot().live!.stale) adopt();
      else if (newerLists !== lists) lists = -1;
    } else {
      name = "refresh";
      grid.refresh();
      await rest();
      if (grid.getSnapshot().live!.stale) failure ??= "refresh: still stale";
      adopt();
    }
    rested = rand() < 0.7;
    if (rested) {
      await rest();
      if (!grid.getSnapshot().live!.stale) adopt();
      compare(`step ${step} ${name}`);
    } else await clock.run(int(60));
  }
  await rest();
  void grid.applyPending();
  await rest();
  if (grid.getSnapshot().live!.stale) failure ??= "at last: still stale";
  adopt();
  compare("at last");
  grid.destroy();
  return failure;
};

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const [from, to] = (env.SOAK_SEEDS ?? "1-12").split("-").map(Number) as [number, number];
const steps = Number(env.SOAK_STEPS ?? 60);

describe("Soak of the deferred live mode over InMemoryAdapter", () => {
  for (const view of ["as given", "sorted", "cursor"] as const) {
    it(`T-LV-34 ${view}: seeds ${from}-${to}, ${steps} steps each`, async () => {
      const failures: string[] = [];
      for (let seed = from; seed <= to; seed += 1) {
        const failure = await run(view, seed, steps, true);
        if (failure !== undefined) failures.push(`${view}: seed ${seed}: ${failure}`);
      }
      expect(failures.join("\n")).toBe("");
    }, 120_000);
  }

  // Two applies in quick succession; a page that was answered and dropped before it landed, which
  // made an older block count as part of the list; a cursor whose own row was deleted.
  const found = [
    // Two applies with a scroll between them; blocks kept for a sort that was taken back.
    ["as given", 7001],
    ["as given", 7008],
    ["as given", 7048],
    // A row that waits to move had an older copy in a block of an earlier list.
    ["as given", 10019],
    // The page behind an outdated cursor was given up, and nothing asked for the viewport again.
    ["cursor", 80030],
    ["cursor", 90038],
    // A row was told to move while an apply was reading: it kept its value of before that apply.
    ["cursor", 80021],
    ["as given", 1190],
    ["as given", 2011],
    ["as given", 2042],
    ["cursor", 3051],
    // A row that moved away and back, over a place that is not loaded.
    ["as given", 5058],
    // An apply ended with a page that was answered and waited for the one next to it.
    ["as given", 170155],
    ["sorted", 170065],
    ["sorted", 30010048],
    ["as given", 30010123],
  ] as const;
  for (const [view, seed] of env.SOAK_SEEDS === undefined ? found : []) {
    it(`T-LV-34 ${view}: seed ${seed}, which found a defect`, async () => {
      expect(await run(view, seed, 100, seed > 7_000)).toBeUndefined();
    });
  }
});
