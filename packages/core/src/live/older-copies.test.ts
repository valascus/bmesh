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
import type { LivePatch, PatchObserver } from "../live/patch";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { keepOnTop } from "../rows/keep-on-top";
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
  groupOf: (i: number) => string = () => "a",
) => {
  let rows: Row[] = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i, g: groupOf(i) }));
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
  /** Every page with this row or a later one is given up. */
  let givesUpFrom = Infinity;
  const slow =
    <TArgs extends unknown[], TAnswer>(
      read: (...args: TArgs) => Promise<TAnswer>,
      reasonOf: (...args: TArgs) => FetchReason | undefined,
    ) =>
    async (...args: TArgs): Promise<TAnswer> => {
      const reason = reasonOf(...args);
      reasons.push(reason?.kind === "invalidate" ? (reason.detail ?? "") : (reason?.kind ?? ""));
      const isNext = givesUp;
      givesUp = false;
      const answer = await read(...args);
      await new Promise<void>((resolve) => clock.scheduleAfter(50, resolve));
      const { value } = answer as { value?: { rows?: readonly Row[] } };
      if (!isNext && !value?.rows?.some(({ n }) => n >= givesUpFrom)) return answer;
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
    giveUpFrom: (n: number) => (givesUpFrom = n),
    push: (patches: readonly LivePatch<Row>[]) =>
      observers.forEach((observer) => observer.onPatches?.(patches)),
    /** The adapter says that anything may be different. */
    invalidate: () => observers.forEach((observer) => observer.onInvalidate?.()),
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

    it(`T-LV-36 wrong ones still are, in the order that is on screen again (${deferred ? "deferred" : "apply"})`, async () => {
      const g = await undone(deferred ? { live: deferredLive() } : {});
      await g.clock.run(1_000);
      const gone = (n: number, index: number): LivePatch<Row> => {
        const rowId = `r${n}`;
        return { kind: "row-delete", rowId, row: { id: rowId, n, g: "a" }, index };
      };
      g.push([gone(3, 3), gone(8, 3)]);
      await g.clock.run(1_000);
      expect(g.warnings).toContain("contradicting-patches");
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

  // Every read that is given up is the reason for the next one.
  it("an adapter that gives up these pages every time is not asked without end", async () => {
    const g = await openGrid(300, { live: deferredLive() });
    await g.scroll(120);
    await g.scroll(0);
    g.change((rows) => rows.slice(2));
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(1_000);

    g.reasons.length = 0;
    g.giveUpFrom(100);
    await g.scroll(120);
    const sent = g.reasons.length;
    await g.clock.run(10_000);
    expect(g.reasons.length - sent).toBe(0);
    g.grid.destroy();
  });

  // The same without a refresh before it: the rows were never loaded.
  for (const pagination of ["cursor", "offset"] as const) {
    for (const groupBy of [[], [{ field: "g" as const }]]) {
      const view = `${pagination}, ${groupBy.length ? "grouped" : "flat"}`;
      it(`${view}: rows that never came are asked for once for each place that the user scrolls to`, async () => {
        const g = await openGrid(300, { live: deferredLive() }, pagination);
        if (groupBy.length > 0) {
          g.grid.setGroupBy(groupBy);
          g.grid.expandAllGroups();
          await g.clock.run(1_000);
        }
        const readsOf = async (act: () => unknown): Promise<number> => {
          g.reasons.length = 0;
          await act();
          await g.clock.run(10_000);
          const newer = g.reasons.length;
          await g.clock.run(10_000);
          expect(g.reasons).toHaveLength(newer); // at rest
          return newer;
        };
        g.giveUpFrom(100);
        const first = await readsOf(() => g.scroll(120));
        expect(first).toBeGreaterThan(0);
        expect(first).toBeLessThanOrEqual(12);
        expect(g.grid.getSnapshot().live!.stale).toBe(true);
        // A place of its own, and the app, are new reasons.
        expect(await readsOf(() => g.scroll(130))).toBeGreaterThan(0);
        g.giveUpFrom(Infinity);
        expect(await readsOf(() => g.grid.retry())).toBeGreaterThan(0);
        expect(g.screen()).not.toContain("placeholder");
        g.grid.destroy();
      });
    }
  }

  // The place was asked for once, but the user has been elsewhere since.
  for (const pagination of ["cursor", "offset"] as const) {
    it(`${pagination}: a place that the user comes back to is asked for again`, async () => {
      const g = await openGrid(300, { live: deferredLive() }, pagination);
      const isGap = () => g.screen().length === 0 || g.screen().includes("placeholder");
      g.giveUpFrom(100);
      await g.scroll(120);
      expect(isGap()).toBe(true);
      g.giveUpFrom(Infinity);
      await g.scroll(0);
      expect(g.screen()[0]).toBe("r0");
      await g.scroll(120);
      expect(isGap()).toBe(false);
      g.grid.destroy();
    });
  }

  // Opening a group is an act of the user, and no scroll. The rows of the second one never came.
  it("two groups that are opened at one place, each after an invalidate, both load (soak seed 70000003)", async () => {
    const g = await openGrid(80, { live: deferredLive() }, "offset", (i) => `g${i % 4}`);
    g.grid.setGroupBy([{ field: "g" }]);
    await g.clock.run(1_000);
    const groups = g.grid.getSnapshot().rows.map(({ rowId }) => rowId);
    for (const id of [groups[3]!, groups[2]!]) {
      g.invalidate();
      await g.clock.run(200);
      expect(g.grid.toggleGroup(id).ok).toBe(true);
      await g.clock.run(5_000);
      expect(g.screen()).not.toContain("placeholder");
    }
    g.grid.destroy();
  });

  it("a window that gets taller has rows in its new part", async () => {
    const options = { live: deferredLive(), overscanRows: 0, prefetchRows: 0 };
    const g = await openGrid(300, options, "offset");
    g.invalidate();
    await g.clock.run(100);
    await g.scroll(100);
    expect(g.screen()).not.toContain("placeholder");
    g.invalidate();
    await g.clock.run(100);
    g.grid.setViewport({ containerHeight: ROW * 80 });
    await g.clock.run(3_000);
    expect(g.grid.getSnapshot().rows.map(({ kind }) => kind)).not.toContain("placeholder");
    g.grid.destroy();
  });

  // Every row that comes is a new reason, and with a cursor it is also what outdates the page.
  for (const pagination of ["cursor", "offset"] as const) {
    for (const at of [95, 105, 150]) {
      it(`${pagination}, at ${at}: rows that keep coming do not make it ask without end`, async () => {
        const g = await openGrid(300, { live: deferredLive() }, pagination);
        g.giveUpFrom(100);
        await g.scroll(at);
        g.reasons.length = 0;
        for (let i = 0; i < 100; i += 1) {
          g.change((rows) => [{ id: `new${i}`, n: 0, g: "a" }, ...rows]);
          await g.clock.run(100);
        }
        expect(g.reasons.length).toBeLessThan(40);
        g.grid.destroy();
      });
    }
  }

  it("an apply whose page is given up ends as failed, and another one reads again", async () => {
    const g = await openGrid(300, { live: deferredLive() }, "offset");
    await g.scroll(120);
    g.invalidate();
    await g.clock.run(100);
    const press = async () => {
      let isOk: boolean | undefined;
      void g.grid.applyPending().then(({ ok }) => (isOk = ok));
      await g.clock.run(10_000);
      return isOk;
    };
    g.giveUpNext();
    expect(await press()).toBe(false);
    expect(g.grid.getSnapshot().live!.stale).toBe(true);
    expect(g.screen()).toEqual(g.server(120));
    expect(await press()).toBe(true);
    expect(g.grid.getSnapshot().live!.stale).toBe(false);
    g.grid.destroy();
  });

  it("closed groups: none of them stays on screen", async () => {
    const name = (i: number): string => `g${String(i).padStart(3, "0")}`;
    const g = await openGrid(300, { live: deferredLive() }, "cursor", name);
    g.grid.setGroupBy([{ field: "g" }]);
    await g.clock.run(1_000);
    await g.scroll(100);
    await g.scroll(0);
    g.change((rows) => rows.slice(2));
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(1_000);

    g.giveUpNext();
    await g.scroll(100);
    const { rows, rowsStartIndex } = g.grid.getSnapshot();
    const at = g.grid.getScroll().top / ROW;
    // The first two groups are gone.
    expect(rows[at - rowsStartIndex]!.rowId).toContain(name(at + 2));
    g.grid.destroy();
  });

  // Its own block can be of an older list. The row on top has its values from elsewhere, so no place
  // on screen lacks a row.
  it("a row that is kept on top is no gap: nothing is read, and what waits does not show", async () => {
    const g = await openGrid(300, { live: deferredLive(), keepOnTop: keepOnTop() }, "offset");
    await g.scroll(150);
    expect(g.grid.keepOnTop!(["r155"]).ok).toBe(true);
    await g.scroll(0);
    g.invalidate();
    void g.grid.applyPending();
    await g.clock.run(2_000);
    expect(g.screen().slice(0, 2)).toEqual(["r155", "r0"]);
    expect(g.grid.getSnapshot().live!.stale).toBe(false);

    g.reasons.length = 0;
    for (const index of [1, 0, 1, 0]) {
      g.invalidate();
      await g.clock.run(100);
      await g.scroll(index);
    }
    expect(g.reasons).toEqual([]);
    g.grid.destroy();
  });
});

describe("acts of the user over pages that are given up", () => {
  for (const pagination of ["cursor", "offset"] as const) {
    for (const isGrouped of [false, true]) {
      const view = `${pagination}, ${isGrouped ? "grouped" : "flat"}`;
      it(`${view}: at random: no gap is left, and nothing is asked for at rest`, async () => {
        const failures: string[] = [];
        for (let seed = 1; seed <= 30; seed += 1) {
          let x = seed * 7919;
          const int = (n: number): number => {
            x = (x * 1103515245 + 12345) & 0x7fffffff;
            return Math.floor((x / 0x80000000) * n);
          };
          const options = { live: deferredLive(), prefetchRows: int(2) * 20 };
          const g = await openGrid(200, options, pagination, (i) => `g${i % 5}`);
          if (isGrouped) g.grid.setGroupBy([{ field: "g" }]);
          await g.clock.run(1_000);
          let come = 0;
          const acts: Record<string, () => unknown> = {
            invalidate: () => g.invalidate(),
            giveUp: () => g.giveUpNext(),
            scroll: () => g.grid.setViewport({ scrollTop: int(180) * ROW }),
            size: () => g.grid.setViewport({ containerHeight: ROW * (5 + int(40)) }),
            scrollToRow: () => g.grid.scrollToRow(`r${int(200)}`),
            insert: () => {
              const row = { id: `new${(come += 1)}`, n: 0, g: "g1" };
              g.change((rows) => [...rows.slice(0, 3), row, ...rows.slice(3)]);
            },
            remove: () => g.change((rows) => rows.filter((_, i) => i !== 5)),
            toggle: () => {
              const groups = g.grid.getSnapshot().rows.filter(({ kind }) => kind === "group");
              if (groups.length > 0) g.grid.toggleGroup(groups[int(groups.length)]!.rowId);
            },
            all: () => (int(2) ? g.grid.expandAllGroups() : g.grid.collapseAllGroups()),
            apply: () => void g.grid.applyPending(),
          };
          const names = Object.keys(acts);
          const trace: string[] = [];
          for (let i = 0; i < 25; i += 1) {
            const name = names[int(names.length)]!;
            trace.push(name);
            acts[name]!();
            await g.clock.run([0, 16, 40, 120, 700][int(5)]!);
          }
          await g.clock.run(3_000);
          g.grid.setViewport({ containerHeight: ROW * VISIBLE });
          // One page may be given up still: the next act makes up for it.
          for (const at of [0, 1, 0, 1]) {
            g.grid.setViewport({ scrollTop: at * ROW });
            await g.clock.run(3_000);
          }
          const sent = g.reasons.length;
          await g.clock.run(5_000);
          const screen = g.screen();
          if (screen.length === 0 || screen.includes("placeholder") || g.reasons.length !== sent) {
            failures.push(
              `${seed}: ${screen.join()} (${g.reasons.length - sent}): ${trace.join()}`,
            );
          }
          g.grid.destroy();
        }
        expect(failures).toEqual([]);
      });

      for (const times of [1, 99]) {
        it(`${view}: an apply ends when ${times === 1 ? "one page is" : "all are"} given up, and a later one shows the list`, async () => {
          const g = await openGrid(300, { live: deferredLive() }, pagination, (i) => `g${i % 5}`);
          if (isGrouped) {
            g.grid.setGroupBy([{ field: "g" }]);
            g.grid.expandAllGroups();
          }
          await g.clock.run(1_000);
          await g.scroll(120);
          g.change((rows) => rows.slice(2));
          g.invalidate();
          await g.clock.run(100);
          const press = async (): Promise<boolean | undefined> => {
            let isOk: boolean | undefined;
            void g.grid.applyPending().then(({ ok }) => (isOk = ok));
            await g.clock.run(5_000);
            return isOk;
          };
          if (times === 1) g.giveUpNext();
          else g.giveUpFrom(0);
          expect(await press()).toBeDefined();
          g.giveUpFrom(Infinity);
          expect(await press()).toBe(true);
          expect(g.grid.getSnapshot().live!.stale).toBe(false);
          expect(g.screen()).not.toContain("placeholder");
          g.grid.destroy();
        });
      }
    }

    it(`${pagination}: a panel that is dragged, and an app that opens all groups at every change`, async () => {
      const g = await openGrid(300, { live: deferredLive() }, pagination, (i) => `g${i % 5}`);
      g.grid.setGroupBy([{ field: "g" }]);
      g.grid.expandAllGroups();
      await g.clock.run(1_000);
      g.giveUpFrom(100);
      await g.scroll(150);
      g.grid.subscribe(() => void g.grid.expandAllGroups());
      for (let i = 0; i < 120; i += 1) {
        g.grid.setViewport({ containerHeight: ROW * VISIBLE + i });
        await g.clock.run(16);
      }
      await g.clock.run(1_000);
      const sent = g.reasons.length;
      await g.clock.run(10_000);
      expect(g.reasons).toHaveLength(sent);
      g.grid.destroy();
    });
  }
});
