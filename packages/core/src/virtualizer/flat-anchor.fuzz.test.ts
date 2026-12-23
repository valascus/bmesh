/**
 * T-VZ-14: random inserts, deletes, moves, new values, refreshes and scrolls of a flat list, against a model that
 * knows the list of the server only (INV-24).
 *
 * - When more than half of the rows that were on screen went by the same number of places, they are painted where
 *   they were. A push of many changes can be published in parts: then that holds from each window to the next.
 * - The scroll of the user counts, once.
 * - At the very top the view stays at the top.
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

  /** Where each row that is drawn is painted, from the top of the viewport: also those just out of view. */
  const painted = (): Map<string, number> => {
    const { rows, rowsStartOffset = 0, renderRowMetrics, viewport } = grid.getSnapshot();
    const at = new Map<string, number>();
    rows.forEach((row, i) => {
      const y = rowsStartOffset + renderRowMetrics!.offsets[i]! - viewport.scrollTop;
      if (row.kind !== "placeholder") at.set(row.rowId, y);
    });
    return at;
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
  const change = (): number => {
    const patches: Patch<ServerRow>[] = [];
    // Mostly one thing, now and then many at once.
    const count = next(5) === 0 ? 1 + next(12) : 1;
    for (let left = count; left > 0; left -= 1) {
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
    return count;
  };

  for (let step = 0; step < STEPS && problems.length === 0; step += 1) {
    const before = painted();
    const listed = new Map(server.rows.map(({ id }, i) => [id, i]));
    const { scrollTop } = grid.getSnapshot().viewport;
    const what = next(10);
    let scrolled = 0;
    const windows: Map<string, number>[] = [];
    const tops: number[] = [];
    /** At the ends of the list there is no room to give. */
    const isEnd = (): boolean => {
      const { scrollTop: top } = grid.getSnapshot().viewport;
      return top <= 0 || top >= lastTop() - 0.5;
    };
    const ends: boolean[] = [];
    const stop = grid.subscribe(() => {
      windows.push(painted());
      ends.push(isEnd());
      tops.push(grid.getSnapshot().viewport.scrollTop);
    });
    if (kind.details && what === 0) {
      const { expandedDetail } = grid.getState();
      const id = [...before.keys()][next(before.size)];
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
      const changes = change();
      await settle();
      const say = (text: string): void => {
        if (problems.length === 0) problems.push(`${text} (after ${log.length})`);
      };
      const isSeen = (y: number, by = 0): boolean => y >= by && y - by < shown * ROW_PX;
      if (scrollTop === 0) {
        if (tops.some((each) => each !== 0)) say(`it left the top: ${tops}`);
      } else {
        let last = before;
        let left = scrolled;
        windows.forEach((at, i) => {
          /** By how much most of the rows went, when the user scrolled by this meanwhile. */
          const went = (by: number): number => {
            const own = [...last].filter(([, y]) => isSeen(y, by));
            const all = own.flatMap(([id, y]) => (at.has(id) ? [at.get(id)! - y + by] : []));
            const most = all.find((y) => all.filter((each) => each === y).length * 2 > own.length);
            // Details that come, go or move with their row on screen: the rows below make room, those above stay.
            const isRoom = [...new Set([...last.keys(), ...at.keys()])].some(
              (id) => id.startsWith("detail:") && at.get(id)! - last.get(id)! + by !== most,
            );
            return isRoom && all.includes(0) ? 0 : (most ?? 0);
          };
          if (left !== 0 && went(left) === 0) left = 0;
          else if (went(0) !== 0 && !ends[i])
            say(`most went ${went(0)} px, of ${[...last.keys()]}`);
          last = at;
        });
        // One change: the list of the server says it alone.
        const places = new Map(server.rows.map(({ id }, i) => [id, i]));
        const own = [...before].filter(([id, y]) => listed.has(id) && isSeen(y, scrolled));
        /** NaN for one that is gone, or that was not loaded for a while: the grid cannot know where it went. */
        const shiftOf = (id: string): number =>
          windows.every((at) => at.has(id)) ? (places.get(id) ?? NaN) - listed.get(id)! : NaN;
        const most = own.find(
          ([id]) => own.filter(([each]) => shiftOf(each) === shiftOf(id)).length * 2 > own.length,
        );
        const now = most && painted().get(most[0]);
        if (changes === 1 && !isEnd() && most && grid.getState().expandedDetail.length === 0) {
          if (now !== most[1] - scrolled) say(`${most[0]} went from ${most[1]} to ${now}`);
        }
      }
    }
    stop();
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
    }, 300_000);
  }
});
