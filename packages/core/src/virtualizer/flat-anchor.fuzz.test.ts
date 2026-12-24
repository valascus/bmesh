/**
 * T-VZ-14: random inserts, deletes, moves, new values, refreshes and scrolls of a flat list, against a model that
 * knows the list of the server only (INV-24). In every window that is published:
 *
 * - When more than half of the rows that were whole on screen went by the same number of places, the first of them
 *   is painted where it was. Rows that are gone count in; when no row was whole, the one at the top edge counts.
 * - Otherwise the offset stays as it is.
 * - The scroll of the user counts, once, and at the very top the view stays at the top.
 * - No row on screen is missing, twice or in another order than the server has it, and no part of it is empty.
 *
 * `BMESH_PLACE_SEED` repeats one sequence, `BMESH_PLACE_FROM` and `BMESH_PLACE_RUNS` choose others.
 */
import { describe, expect, it } from "vitest";
import {
  createTestServer,
  LATENCY,
  makeRows,
  mountServer,
  ROW_PX,
  type ServerRow,
} from "../fetch/fetch-server.harness";
import type { Patch } from "../live/patch";

const RUNS = Number(process.env.BMESH_PLACE_RUNS ?? 10);
const FROM = Number(process.env.BMESH_PLACE_FROM ?? 1);
const ONE = process.env.BMESH_PLACE_SEED;
const STEPS = 30;
/** Changes that the model could say something about. */
let judged = 0;
let changed = 0;

const random = (seed: number): ((below: number) => number) => {
  let a = (seed * 0x9e3779b1) >>> 0;
  return (below) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
};

interface Kind {
  readonly name: string;
  readonly isLive: boolean;
  readonly details?: boolean;
}
const KINDS: readonly Kind[] = [
  { name: "live", isLive: true },
  { name: "polled", isLive: false },
  { name: "live, open details", isLive: true, details: true },
  { name: "polled, open details", isLive: false, details: true },
];

const run = async (seed: number, kind: Kind): Promise<string[]> => {
  const next = random(seed);
  const shown = [3, 6, 20][next(3)]!;
  const server = createTestServer(makeRows([shown - 1, 60, 300][next(3)]!), {
    isLive: kind.isLive,
  });
  const h = await mountServer(server, {
    maxRowsPerRequest: 50,
    detailRows: true,
    initialViewport: { containerHeight: ROW_PX * shown, rowHeight: ROW_PX },
  });
  const { grid } = h;
  const log: string[] = [];
  const problems: string[] = [];
  let made = 0;

  interface Painted {
    /** From the top of the viewport. */
    readonly y: number;
    readonly height: number;
  }
  /** The rows that are drawn, also those just out of view. A detail row is named after its row. */
  const painted = (): Map<string, Painted> => {
    const { rows, rowsStartOffset = 0, renderRowMetrics, viewport } = grid.getSnapshot();
    const { offsets, heights } = renderRowMetrics!;
    return new Map(
      rows.flatMap((row, i) =>
        row.kind === "placeholder"
          ? []
          : [
              [
                row.rowId,
                { y: rowsStartOffset + offsets[i]! - viewport.scrollTop, height: heights[i]! },
              ] as const,
            ],
      ),
    );
  };
  const lastTop = (): number => {
    const { scrollHeight = 0, viewport } = grid.getSnapshot();
    return Math.max(0, scrollHeight - viewport.containerHeight);
  };
  const settle = async (): Promise<void> => {
    const { calls } = h.adapter;
    // Until nothing more is asked for.
    for (let i = 0, sent = -1; i < 12 && (i < 3 || sent !== calls.length); i += 1) {
      sent = calls.length;
      await h.advance(LATENCY);
    }
  };
  /** Changes the list as a colleague does, and says so. */
  const change = (): void => {
    const patches: Patch<ServerRow>[] = [];
    // Mostly one thing, now and then many at once.
    for (let left = next(5) === 0 ? 1 + next(12) : 1; left > 0; left -= 1) {
      const { rows } = server;
      const what = next(8);
      // Half of them near the screen.
      const near = Math.floor(grid.getSnapshot().viewport.scrollTop / ROW_PX) + next(shown * 2) - 4;
      const any = (size: number): number =>
        next(2) === 0 ? next(size) : Math.max(0, Math.min(size - 1, near));
      if (what < 3 || rows.length < 2) {
        const index = any(rows.length + 1);
        const row: ServerRow = { id: `new${(made += 1)}`, n: -made };
        server.rows = [...rows.slice(0, index), row, ...rows.slice(index)];
        patches.push({ kind: "row-insert", rowId: row.id, row, index });
        log.push(`insert ${row.id} at ${index}`);
        continue;
      }
      const index = any(rows.length);
      const row = rows[index]!;
      if (what < 5) {
        server.rows = rows.filter((each) => each !== row);
        patches.push({ kind: "row-delete", rowId: row.id, row, index });
        log.push(`delete ${row.id} at ${index}`);
      } else if (what < 7) {
        const rest = rows.filter((each) => each !== row);
        const toIndex = any(rows.length);
        server.rows = [...rest.slice(0, toIndex), row, ...rest.slice(toIndex)];
        patches.push({ kind: "row-move", rowId: row.id, fromIndex: index, toIndex });
        log.push(`move ${row.id} from ${index} to ${toIndex}`);
      } else {
        const value = { ...row, n: 1_000 + next(1_000) };
        server.rows = rows.map((each) => (each === row ? value : each));
        patches.push({ kind: "row-update", rowId: row.id, row: value, previousRow: row });
        log.push(`value of ${row.id}`);
      }
    }
    if (kind.isLive) server.emit(patches);
    else grid.refresh();
  };

  for (let step = 0; step < STEPS && problems.length === 0; step += 1) {
    const before = painted();
    const listed = new Map(server.rows.map(({ id }, i) => [id, i]));
    const { scrollTop } = grid.getSnapshot().viewport;
    const what = next(10);
    let scrolled = 0;
    const windows: { at: Map<string, Painted>; top: number; isEnd: boolean; lost: Set<string> }[] =
      [];
    /** At the ends of the list there is no room to give. */
    const isEnd = (): boolean => {
      const { scrollTop: top } = grid.getSnapshot().viewport;
      return top <= 0 || top >= lastTop() - 0.5;
    };
    const rowOf = (id: string): string => id.replace("detail:", "");
    const stop = grid.subscribe(() => {
      const lost = [...before.keys()].filter((id) => grid.getRow(rowOf(id)) === undefined);
      const { scrollTop: top } = grid.getSnapshot().viewport;
      windows.push({ at: painted(), top, isEnd: isEnd(), lost: new Set(lost) });
    });
    if (kind.details && what === 0) {
      const { expandedDetail } = grid.getState();
      const id = rowOf([...before.keys()][next(before.size)] ?? "");
      log.push(`details of ${id}`);
      if (id) grid.toggleDetail(id);
      if (expandedDetail.length > 6) grid.setDetailExpansion([]);
      await settle();
    } else if (what < 4) {
      const to = next(4) === 0 ? lastTop() : next(6) === 0 ? 0 : next(lastTop() + 1);
      log.push(`scroll to ${to}`);
      grid.setViewport({ scrollTop: to });
      await settle();
    } else {
      if (scrollTop > 0 && next(3) === 0) {
        const to = Math.min(lastTop(), scrollTop + next(ROW_PX * 3));
        scrolled = to - scrollTop;
        log.push(`scroll by ${scrolled}, and`);
        grid.setViewport({ scrollTop: to });
      }
      change();
      changed += 1;
      await settle();
      const say = (text: string): void => {
        if (problems.length === 0) problems.push(`${text} (after ${log.length})`);
      };
      const places = new Map(server.rows.map(({ id }, i) => [id, i]));
      const shiftOf = (id: string): number =>
        (places.get(rowOf(id)) ?? NaN) - listed.get(rowOf(id))!;
      const height = shown * ROW_PX;
      const all = [...before].map(([id, { y, height: own }]) => ({ id, y: y - scrolled, own }));
      const whole = all.filter(({ y, own }) => y >= 0 && y + own <= height);
      const seen = whole.length > 0 ? whole : all.filter(({ y, own }) => y <= 0 && y + own > 0);
      const isMost = (by: number, rows: typeof seen): boolean =>
        rows.filter(({ id }) => shiftOf(id) === by).length * 2 > seen.length;
      /** The rows that are drawn follow each other in this list of the server. */
      const isOf = (
        list: ReadonlyMap<string, number>,
        at: ReadonlyMap<string, Painted>,
      ): boolean => {
        const ids = [...at.keys()].filter((id) => rowOf(id) === id);
        return ids.every((id, i) => list.get(id) === list.get(ids[0]!)! + i);
      };
      // Else a row of this push was not loaded: the grid hears of it later, and goes by what it knows.
      const isOneStep = windows.every(({ at }) => isOf(listed, at) || isOf(places, at));
      if (isOneStep) judged += 1;
      windows.forEach(({ at, top }, i) => {
        // The user's scroll can be published first.
        const isOver = i === windows.length - 1;
        const isAt = (now: number, wanted: number): boolean =>
          Math.abs(now - wanted) < 0.01 ||
          (!isOver && Math.abs(now - scrolled - wanted) < 0.01 && scrolled !== 0);
        if (scrollTop === 0 && top !== 0) say(`it left the top: ${top}`);
        if (!isOneStep || !isOf(places, at)) return;
        if (scrollTop === 0 || windows.slice(0, i + 1).some((each) => each.isEnd)) return;
        // A row that is elsewhere, in a block that is not loaded, is gone for the grid.
        const lost = new Set(windows.flatMap((each) => [...each.lost]));
        const known = seen.filter(({ id }) => !lost.has(id));
        const steady = seen.find(({ id }) => isMost(shiftOf(id), known) && at.has(id));
        if (steady && isMost(shiftOf(steady.id), known)) {
          const now = at.get(steady.id)!.y;
          if (!isAt(now, steady.y)) say(`${steady.id} went from ${steady.y} to ${now}`);
        } else if (seen.some(({ id }) => isMost(shiftOf(id), seen))) {
          // It depends on rows that were not loaded for a while.
        } else if (!isAt(-top, -scrollTop - scrolled)) {
          // Details that land above the screen later push it, and the rows on it stay.
          const last = windows[i - 1]?.at;
          const isSteady = [...at].some(([id, { y }]) => last?.get(id)?.y === y);
          if (!kind.details || !isSteady) say(`no majority, and ${scrollTop} to ${top}`);
        }
      });
    }
    stop();
    if (grid.getSnapshot().viewport.scrollTop > lastTop() + 0.5)
      problems.push("past the end of the list");
    // What is on screen is the list of the server.
    const {
      rows,
      rowsStartIndex,
      renderRowMetrics,
      rowsStartOffset = 0,
      viewport,
    } = grid.getSnapshot();
    const ids = rows.flatMap((row, i) => {
      const y = rowsStartOffset + renderRowMetrics!.offsets[i]! - viewport.scrollTop;
      const isSeen = y + renderRowMetrics!.heights[i]! > 0 && y < shown * ROW_PX;
      return isSeen && row.kind !== "detail" ? [row.rowId] : [];
    });
    const from = server.rows.findIndex(({ id }) => id === ids[0]);
    const wanted = server.rows.slice(from, from + ids.length).map(({ id }) => id);
    if (ids.join() !== wanted.join()) problems.push(`${ids.join()}, not ${wanted.join()}`);
    const hasAll =
      rowsStartOffset + renderRowMetrics!.totalHeight >=
      Math.min(viewport.scrollTop + shown * ROW_PX, grid.getSnapshot().scrollHeight ?? 0);
    if (!hasAll || (rowsStartIndex > 0 && rowsStartOffset > viewport.scrollTop)) {
      problems.push(`it is empty in part at ${viewport.scrollTop}`);
    }
  }
  h.destroy();
  return problems.length === 0 ? [] : [`seed ${seed}, ${shown} rows shown`, ...problems, ...log];
};

/** Each found a fault once. */
const FIXED: readonly (readonly [seed: number, kind: string])[] = [
  // The moved row was still in an older block, at its old place, and the view went there.
  [52, "polled"],
  // The first row had its details open and left: the next one was at the same index, and not in its place.
  [95_000_454, "polled, open details"],
  [95_000_383, "live, open details"],
  // Rows with other heights came instead, as many as before: the list ended above the scroll position.
  [170_010_561, "live, open details"],
];

describe("T-VZ-14 what is on screen keeps its place in a flat list, whatever happens to the list", () => {
  for (const kind of KINDS) {
    it(`stays (${kind.name})`, async () => {
      const seeds = ONE
        ? [Number(ONE)]
        : [
            ...FIXED.flatMap(([seed, name]) => (name === kind.name ? [seed] : [])),
            ...Array.from({ length: RUNS }, (_, i) => FROM + i),
          ];
      const failed: string[][] = [];
      for (const seed of seeds) {
        const problems = await run(seed, kind);
        if (problems.length > 0) failed.push(problems);
      }
      if (failed.length > 0) {
        console.info(
          `${kind.name}: ${failed.length} of ${seeds.length} failed\n${failed
            .slice(0, 8)
            .map((each) => each.slice(0, 2).join(": "))
            .join("\n")}`,
        );
      }
      expect(failed.sort((a, b) => a.length - b.length)[0] ?? []).toEqual([]);
      expect(judged / changed).toBeGreaterThan(0.8);
    }, 300_000);
  }
});
