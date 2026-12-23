/**
 * Rows of another list than the one on screen stay in the cache: those of a sort that was taken back,
 * and those that a refresh did not read. Nothing may take them for rows of the list (T-LV-34).
 */
import { describe, expect, it } from "vitest";
import { Clock, ROW, VISIBLE } from "../fetch/soak.harness";
import { err, gridError } from "../adapter/errors";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import type { PatchObserver } from "../live/patch";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "./deferred-live";

interface Row {
  id: string;
  n: number;
  g: string;
}
const BY_N = [{ field: "n" as const, direction: "desc" as const }];

const openGrid = async (
  count: number,
  options: Partial<CreateGridOptions<Row>> = {},
  pagination: "offset" | "cursor" = "cursor",
) => {
  let rows: Row[] = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i, g: "a" }));
  const memory = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "n", field: "n", type: "number" },
      { id: "g", field: "g", type: "string" },
    ],
    getRowId: (row) => row.id,
    capabilities: { pagination, maxPageSize: 40, pageSize: 20 },
  });
  const clock = new Clock();
  const reasons: string[] = [];
  const observers = new Set<PatchObserver<Row>>();
  /** The next page is given up: the adapter cannot tell any more where it starts. */
  let givesUp = false;
  const slow =
    <TArgs extends unknown[], TAnswer>(
      read: (...args: TArgs) => Promise<TAnswer>,
      reasonOf: (...args: TArgs) => FetchReason | undefined,
    ) =>
    async (...args: TArgs): Promise<TAnswer> => {
      const reason = reasonOf(...args);
      reasons.push(reason?.kind === "invalidate" ? (reason.detail ?? "") : (reason?.kind ?? ""));
      const isGivenUp = givesUp;
      givesUp = false;
      const answer = await read(...args);
      await new Promise<void>((resolve) => clock.scheduleAfter(50, resolve));
      if (!isGivenUp) return answer;
      for (const observer of observers) observer.onInvalidate?.();
      return err(gridError("aborted", "Outdated.")) as TAnswer;
    };
  memory.getRows = slow(memory.getRows.bind(memory), (_, ctx) => ctx?.reason);
  memory.getGroupChildren = slow(memory.getGroupChildren.bind(memory), ({ reason }) => reason);
  const subscribe = memory.subscribe.bind(memory);
  memory.subscribe = (observer) => {
    observers.add(observer);
    return subscribe(observer);
  };
  const grid = createGrid<Row>({
    adapter: memory,
    getRowId: (row) => row.id,
    scheduler: clock,
    rowHeight: ROW,
    overscanRows: 5,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    blockCache: { blockSize: 20, maxBlocks: 40 },
    ...options,
  });
  const warnings: string[] = [];
  grid.diagnostics.subscribeWarnings(({ kind }) => warnings.push(kind));
  await clock.run(1_000);
  return {
    grid,
    clock,
    warnings,
    reasons,
    giveUpNext: () => (givesUp = true),
    server: (from: number) => rows.slice(from, from + VISIBLE).map(({ id }) => id),
    change(to: (rows: readonly Row[]) => Row[]) {
      rows = to(rows);
      memory.setData(rows);
    },
    async scroll(index: number) {
      grid.setViewport({ scrollTop: index * ROW });
      await clock.run(2_000);
    },
    screen() {
      const { rows: shown, rowsStartIndex, viewport } = grid.getSnapshot();
      const first = Math.floor(viewport.scrollTop / ROW) - rowsStartIndex;
      return shown
        .slice(first, first + VISIBLE)
        .map(({ kind, rowId }) => (kind === "data" ? rowId : kind));
    },
  };
};

/** Takes the rows out and puts them in at `to`, in this order. */
const moved =
  (to: number, ...ids: string[]) =>
  (rows: readonly Row[]): Row[] => {
    const next = rows.filter(({ id }) => !ids.includes(id));
    next.splice(to, 0, ...ids.map((id) => rows.find((row) => row.id === id)!));
    return next;
  };

describe("rows of a sort that was taken back", () => {
  /** The rows of the other order are on screen until those of this one are there. */
  const undone = async (options: Partial<CreateGridOptions<Row>>) => {
    const g = await openGrid(1_000, options);
    g.grid.setSort(BY_N);
    await g.clock.run(1_000);
    g.grid.setSort([]);
    await g.clock.run(20);
    return g;
  };
  for (const deferred of [true, false]) {
    it(`T-LV-36 right moves are not called a contradiction (${deferred ? "deferred" : "apply"}, soak seed 96015)`, async () => {
      const g = await undone(deferred ? { live: deferredLive() } : {});
      // Loaded in the other order only, where they are ten places from each other the other way round.
      g.change(moved(500, "r990", "r980"));
      await g.clock.run(1_000);
      expect(g.warnings).toEqual([]);
      g.grid.destroy();
    });
  }
});

describe("rows that a refresh did not read", () => {
  // The user scrolls to them, and the page that would replace them is given up.
  for (const pagination of ["cursor", "offset"] as const) {
    for (const groupBy of [[], [{ field: "g" as const }]]) {
      const view = `${pagination}, ${groupBy.length ? "grouped" : "flat"}`;
      it(`T-LV-34 ${view}: none of them stays on screen (soak seed 96110)`, async () => {
        const g = await openGrid(300, { live: deferredLive() }, pagination);
        if (groupBy.length > 0) {
          g.grid.setGroupBy(groupBy);
          g.grid.expandAllGroups();
          await g.clock.run(1_000);
        }
        const header = groupBy.length;
        await g.scroll(100 + header);
        await g.scroll(0);
        g.change((rows) => rows.slice(2));
        g.grid.refresh({ mode: "revalidate" });
        await g.clock.run(1_000);
        expect(g.grid.getSnapshot().live!.stale).toBe(false);

        g.reasons.length = 0;
        g.giveUpNext();
        await g.scroll(100 + header);
        // The view keeps its first row (INV-24), so it may be at another place by now.
        expect(g.screen()).toEqual(g.server(g.grid.getScroll().top / ROW - header));
        expect(g.grid.getSnapshot().live!.stale).toBe(true);
        expect(new Set(g.reasons)).toEqual(new Set(["stale-revalidate", "newer-list"]));
        // Read once: nothing more is asked for by itself.
        const sent = g.reasons.length;
        await g.clock.run(10_000);
        expect(g.reasons).toHaveLength(sent);
        g.grid.destroy();
      });
    }
  }
});
