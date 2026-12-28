/**
 * T-VZ-18: what is on screen keeps its place in a grouped list, whatever happens to the list (INV-24).
 *
 * The rule: the first row on screen stays where it is; if it left, the first one below it that did not. A row leaves
 * when it is deleted, when its group closes, and when it goes elsewhere by itself.
 *
 * The random test knows which rows went by themselves, because it moved them. The grid has to find out. The screen
 * is judged when all answers have landed. `BMESH_GROUP_PLACE_SEED` repeats one sequence, `BMESH_GROUP_PLACE_FROM`
 * and `BMESH_GROUP_PLACE_RUNS` choose others. With many rows at once about one of 300 sequences fails (71, 910271,
 * 500254): three such changes in one step can leave no row that shows what moved. And a row that goes elsewhere can
 * have the same place in the whole list as before, when as many rows came in above it (500251): the frame ends at
 * once then, as it does in a scroll.
 */
import { describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { ok } from "../adapter/errors";
import { createFetchHarness, type FetchHarness } from "../fetch/fetch-determinism.harness";
import { internalOf } from "../grid/internal-grid-api";
import { groupKeyId, type GroupRow, type GroupScopePart } from "../grouping/group-rows";
import { deferredLive } from "../live/deferred-live";
import type { PatchObserver } from "../live/patch";
import { goneElsewhere } from "../projection/gone-elsewhere";

vi.mock("../projection/gone-elsewhere", async (original) => {
  const own = await original<typeof import("../projection/gone-elsewhere")>();
  return { goneElsewhere: vi.fn(own.goneElsewhere) };
});

const RUNS = Number(process.env.BMESH_GROUP_PLACE_RUNS ?? 6);
const FROM = Number(process.env.BMESH_GROUP_PLACE_FROM ?? 1);
const ONE = process.env.BMESH_GROUP_PLACE_SEED;
const LATENCY = 100;
const HEIGHT = 32;

interface Row {
  readonly id: string;
  readonly top: string;
  readonly team: string;
}
interface Team {
  readonly key: string;
  readonly top: string;
  rows: string[];
}
type Mode = "polled" | "live" | "deferred";
interface Options {
  readonly mode?: Mode;
  /** The teams are in two groups of their own. */
  readonly isDeep?: boolean;
  /** Up to 30 rows at once are added or put elsewhere. */
  readonly isBulk?: boolean;
  readonly shown?: number;
  readonly rowHeight?: number;
  readonly page?: number;
}

const teamId = (team: Team, isDeep: boolean): string =>
  `group:${isDeep ? `top:${groupKeyId(team.top)}|` : ""}team:${groupKeyId(team.key)}`;

/** Teams with their rows in the order of the server, and a grid that shows them. */
const mount = async (sizes: readonly number[], options: Options = {}) => {
  const { mode = "polled", isDeep = false, shown = 20, rowHeight = HEIGHT, page = 50 } = options;
  const teams = sizes.map((size, t): Team => ({
    key: `t${t}`,
    top: isDeep && t * 2 >= sizes.length ? "B" : "A",
    rows: Array.from({ length: size }, (_, i) => `t${t}-${i}`),
  }));
  const observers = new Set<PatchObserver<Row>>();
  let clock: FetchHarness<Row> | undefined;
  const later = <T>(read: () => T): Promise<T> =>
    new Promise((resolve) => clock!.scheduler.scheduleAfter(LATENCY, () => resolve(read())));
  const groupBy = isDeep
    ? [{ field: "top" as const }, { field: "team" as const }]
    : [{ field: "team" as const }];
  const childrenOf = (path: readonly GroupScopePart<Row>[], offset: number, limit: number) => {
    const totalCount = teams.reduce((sum, { rows }) => sum + rows.length, 0);
    const keys = path.map(({ key }) => key);
    if (path.length === groupBy.length) {
      const team = teams.find(({ key }) => key === keys.at(-1));
      const rows = (team?.rows ?? []).map((id): Row => ({ id, top: team!.top, team: team!.key }));
      return {
        kind: "flat" as const,
        rows: rows.slice(offset, offset + limit),
        totalCount: rows.length,
      };
    }
    const own = isDeep && path.length === 1 ? teams.filter(({ top }) => top === keys[0]) : teams;
    const groupOf = (
      field: "top" | "team",
      key: string,
      id: string,
      of: readonly Team[],
    ): GroupRow<Row> => ({
      kind: "group",
      id,
      level: path.length,
      field,
      key,
      path: [...path, { field, key }],
      rowCount: of.reduce((sum, { rows }) => sum + rows.length, 0),
      ...(field === "top" && { childCount: of.length }),
      aggregations: {},
    });
    const groups =
      isDeep && path.length === 0
        ? ["A", "B"].map((top) =>
            groupOf(
              "top",
              top,
              `group:top:${groupKeyId(top)}`,
              teams.filter((team) => team.top === top),
            ),
          )
        : own.map((team) => groupOf("team", team.key, teamId(team, isDeep), [team]));
    return {
      kind: "grouped" as const,
      groups: groups.slice(offset, offset + limit),
      groupCount: groups.length,
      totalCount,
    };
  };
  const adapter: Adapter<Row> = {
    capabilities: { ...defaultInMemoryCapabilities("offset"), pageSize: page },
    columns: [
      { id: "top", field: "top", type: "string" },
      { id: "team", field: "team", type: "string" },
    ],
    getRows: ({ range }) =>
      later(() => ok(childrenOf([], range.kind === "offset" ? range.offset : 0, range.limit))),
    getGroupChildren: ({ path, range }) =>
      later(() => ok(childrenOf(path, range.offset, range.limit))),
    subscribe(observer) {
      observers.add(observer);
      return () => observers.delete(observer);
    },
  };
  const h = createFetchHarness<Row>({
    adapter,
    getRowId: ({ id }) => id,
    maxRowsPerRequest: page,
    detailRows: true,
    initialViewport: { containerHeight: shown * rowHeight, rowHeight },
    ...(mode === "deferred" && { live: deferredLive() }),
  });
  clock = h;
  const { grid } = h;
  const land = async (): Promise<void> => {
    // Until nothing more is asked for.
    for (let i = 0, sent = -1; i < 20 && (i < 3 || sent !== h.adapter.calls.length); i += 1) {
      sent = h.adapter.calls.length;
      await h.advance(LATENCY);
    }
    // A grouped view is read again once a second at most.
    if (mode !== "polled") for (let i = 0; i < 12; i += 1) await h.advance(LATENCY);
  };
  await land();
  grid.setGroupBy(groupBy);
  await land();
  const painted = (): Map<string, { y: number; height: number }> => {
    const { rows, rowsStartOffset = 0, renderRowMetrics, viewport } = grid.getSnapshot();
    const { offsets, heights } = renderRowMetrics!;
    return new Map(
      rows.flatMap((row, i) => {
        const y = rowsStartOffset + offsets[i]! - viewport.scrollTop;
        return row.kind === "placeholder" ? [] : [[row.rowId, { y, height: heights[i]! }] as const];
      }),
    );
  };
  return {
    h,
    grid,
    teams,
    land,
    painted,
    yOf: (id: string) => painted().get(id)?.y,
    id: (t: number) => teamId(teams[t]!, isDeep),
    async scroll(top: number): Promise<void> {
      grid.setViewport({ scrollTop: top });
      await land();
    },
    /** The list changed as a colleague changes it, and the grid hears of it in its own way. */
    async tell(): Promise<void> {
      if (mode === "polled") grid.refresh();
      else for (const observer of observers) observer.onInvalidate?.();
      await land();
      if (mode !== "deferred") return;
      const applied = grid.applyPending();
      await land();
      await applied;
    },
  };
};
type Mounted = Awaited<ReturnType<typeof mount>>;
const take = (m: Mounted, id: string): void => {
  for (const team of m.teams) team.rows = team.rows.filter((each) => each !== id);
};
const put = (m: Mounted, id: string, t: number, index: number): void => {
  take(m, id);
  m.teams[t]!.rows.splice(index, 0, id);
};
/** The first team is open, and the row in place 60 of the list, `t0-59`, is the first one on screen. */
const mountAt60 = async (options: Options = {}, sizes: readonly number[] = [100, 100, 100]) => {
  const m = await mount(sizes, options);
  m.grid.toggleGroup(m.id(0));
  await m.land();
  // One screen at a time: in a list that is too long for the browser a longer way is not one to one.
  for (let i = 0; i < 3; i += 1)
    await m.scroll(m.grid.getScroll().top + 20 * (options.rowHeight ?? HEIGHT));
  expect(m.yOf("t0-59")).toBe(0);
  return m;
};

describe("T-VZ-18 the first row on screen of a grouped list goes elsewhere by itself", () => {
  for (const mode of ["polled", "live", "deferred"] as const) {
    for (const [where, t, index] of [
      ["to the top of its group", 0, 5],
      ["to the end of its group", 0, 99],
      ["into a closed group", 2, 5],
      ["into an open group above it", 0, 0],
    ] as const) {
      it(`${where}: the next one keeps its place (${mode})`, async () => {
        const m = await mountAt60({ mode });
        put(m, "t0-59", t, index);
        await m.tell();
        const now = m.yOf("t0-60");
        m.h.destroy();
        expect(now).toBe(HEIGHT);
      });
    }
  }

  it("into an open group far above, from one that has no other row", async () => {
    const m = await mount([40, 1, 60]);
    m.grid.expandAllGroups();
    await m.land();
    // The header of team 1 is at 41.
    await m.scroll(42 * HEIGHT);
    expect(m.yOf("t1-0")).toBe(0);
    put(m, "t1-0", 0, 3);
    await m.tell();
    const now = m.yOf(m.id(2));
    m.h.destroy();
    expect(now).toBe(HEIGHT);
  });

  it("a closed group goes to the top of the list: the view does not follow it", async () => {
    const m = await mount(Array.from({ length: 60 }, () => 3));
    await m.scroll(30 * HEIGHT);
    const [next, first] = [m.id(31), m.teams.splice(30, 1)[0]!];
    m.teams.unshift(first);
    await m.tell();
    const now = m.yOf(next);
    m.h.destroy();
    expect(now).toBe(HEIGHT);
  });

  it("three rows at once: the first of the others keeps its place", async () => {
    const m = await mountAt60();
    for (const id of ["t0-59", "t0-60", "t0-61"]) put(m, id, 0, 4);
    await m.tell();
    const now = m.yOf("t0-62");
    m.h.destroy();
    expect(now).toBe(3 * HEIGHT);
  });

  it("in a list that is too long for the browser", async () => {
    // 503 rows of 40,000 px.
    const m = await mountAt60({ rowHeight: 40_000 }, [500, 5, 5]);
    put(m, "t0-59", 0, 5);
    await m.tell();
    const now = m.yOf("t0-60");
    m.h.destroy();
    expect(now).toBeCloseTo(40_000, 3);
  });

  it("a row whose open detail fills the screen goes elsewhere: the view goes with what the user reads", async () => {
    const m = await mountAt60();
    m.grid.setDetailExpansion(["t0-59"]);
    m.grid.setRenderRowHeight("detail:t0-59", 1_200);
    await m.scroll(61 * HEIGHT + 100);
    expect(m.yOf("detail:t0-59")).toBe(-100);
    put(m, "t0-59", 0, 30);
    await m.tell();
    const now = m.yOf("detail:t0-59");
    m.h.destroy();
    expect(now).toBe(-100);
  });
});

it("T-VZ-18 a scroll, and a change below the screen, do not look for rows that went elsewhere", async () => {
  const m = await mountAt60();
  vi.mocked(goneElsewhere).mockClear();
  for (let i = 1; i <= 30; i += 1) await m.scroll(60 * HEIGHT + 11 * i);
  m.teams[2]!.rows.splice(5, 0, "new");
  await m.tell();
  expect(goneElsewhere).not.toHaveBeenCalled();
  await m.scroll(60 * HEIGHT);
  put(m, "t0-59", 0, 5);
  await m.tell();
  m.h.destroy();
  expect(goneElsewhere).toHaveBeenCalledTimes(1);
});

describe("T-VZ-18 a list that is too long for the browser gets another height below the screen: the view stays", () => {
  // Rows of 40,000 px: more than 250 of them are too long.
  for (const [what, sizes] of [
    ["too long before and after", [300, 5, 200]],
    ["too long with the group only", [100, 5, 200]],
  ] as const) {
    it(what, async () => {
      const m = await mount(sizes, { rowHeight: 40_000, shown: 6 });
      m.grid.expandAllGroups();
      await m.land();
      for (let i = 0; i < 12; i += 1) await m.scroll(m.grid.getScroll().top + 5 * 40_000);
      const seen = [...m.painted()].find(([, { y }]) => y >= 0)!;
      const wanted = seen[1].y;
      const places: (number | undefined)[] = [];
      for (let i = 0; i < 2; i += 1) {
        m.grid.toggleGroup(m.id(2));
        await m.land();
        places.push(m.yOf(seen[0]));
      }
      m.h.destroy();
      for (const y of places) expect(y).toBeCloseTo(wanted, 3);
    });
  }
});

const random = (seed: number): ((below: number) => number) => {
  let a = (seed * 0x9e3779b1) >>> 0;
  return (below) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
};
/** Changes, and those that the model could judge. */
let changed = 0;
let judged = 0;

const run = async (seed: number, options: Options): Promise<string[]> => {
  const next = random(seed);
  const shown = [6, 12, 20][next(3)]!;
  // Heights of a list that is too long for the browser, now and then.
  const rowHeight = next(5) === 0 ? 40_000 : HEIGHT;
  const sizes = Array.from({ length: 20 + next(20) }, () => [1, 3, 8, 30, 70][next(5)]!);
  const m = await mount(sizes, { ...options, shown, rowHeight, page: [10, 50][next(2)]! });
  const { grid, teams } = m;
  const log: string[] = [];
  const problems: string[] = [];
  let made = 0;
  const lastTop = (): number => {
    const { scrollHeight = 0, viewport } = grid.getSnapshot();
    return Math.max(0, scrollHeight - viewport.containerHeight);
  };
  const idOf = (team: Team): string => teamId(team, options.isDeep ?? false);
  const rowOf = (id: string): string => id.replace("detail:", "");
  grid.expandAllGroups();
  await m.land();
  await m.scroll(next(Math.floor(lastTop())));

  for (let step = 0; step < 14 && problems.length === 0; step += 1) {
    const { scrollTop } = grid.getSnapshot().viewport;
    const before = m.painted();
    const order = [...before.keys()];
    const near = order.map(rowOf).filter((id) => teams.some(({ rows }) => rows.includes(id)));
    const team = (): Team =>
      next(2) === 0
        ? teams[next(teams.length)]!
        : (teams.find(({ rows }) => rows.includes(near[next(near.length)]!)) ?? teams[0]!);
    /** What went elsewhere by itself in this step. */
    const left = new Set<string>();
    /**
     * Not in the list for a while: a new group sent its group to the next page, which was not read yet. The grid
     * goes by other rows then, as a flat list does.
     */
    const lost = new Set<string>();
    const windows: ReturnType<typeof m.painted>[] = [];
    /** 14 rows that go up past 4 are the same as 4 that go down past 14: then nobody can say which went. */
    let isUnclear = false;
    /** A list that is shorter for a while has no room to give. */
    let wasAtEnd = false;
    /** The group of each row and of each group. */
    const homes = new Map(
      teams.flatMap((own) => [
        [idOf(own), own.top] as const,
        ...own.rows.map((id) => [id, idOf(own)] as const),
      ]),
    );
    const stop = grid.subscribe(() => {
      for (const id of order) if (grid.getRenderRow(id) === undefined) lost.add(id);
      windows.push(m.painted());
      const { scrollTop: at } = grid.getSnapshot().viewport;
      wasAtEnd ||= at <= 0 || at >= lastTop() - 1;
    });
    const what = next(12);
    if (what === 0) {
      const to = next(5) === 0 ? 0 : next(Math.floor(lastTop()) + 1);
      log.push(`scroll to ${to}`);
      stop();
      await m.scroll(to);
      continue;
    }
    if (what <= 2) {
      const own = team();
      log.push(`toggle ${own.key}`);
      grid.toggleGroup(idOf(own));
      await m.land();
    } else if (what === 3 && next(3) === 0) {
      log.push(next(2) === 0 ? "expand all" : "collapse all");
      if (log.at(-1) === "expand all") grid.expandAllGroups();
      else grid.collapseAllGroups();
      await m.land();
    } else if (what <= 4 && near.length > 0) {
      const id = near[next(near.length)]!;
      log.push(`detail of ${id}`);
      grid.toggleDetail(id);
      grid.setRenderRowHeight(`detail:${id}`, rowHeight * (1 + next(4)));
      await m.land();
    } else {
      for (let many = next(4) === 0 ? 3 : 1; many > 0; many -= 1) {
        const own = team();
        const other = team();
        const kind = next(7);
        const found = next(3) > 0 && near.length > 0 ? near[next(near.length)] : own.rows[0];
        // An earlier change of this step can have deleted it.
        const id = teams.some(({ rows }) => rows.includes(found!)) ? found : undefined;
        if (options.isBulk && next(3) > 0 && id !== undefined) {
          const from = teams.find(({ rows }) => rows.includes(id))!;
          const at = from.rows.indexOf(id);
          const isNew = next(4) === 0;
          const size = 1 + next(30);
          const block = isNew
            ? Array.from({ length: size }, () => `new${(made += 1)}`)
            : from.rows.slice(at, at + size);
          for (const row of block) take(m, row);
          const to = next(4) === 0 ? other : from;
          const index = next(to.rows.length + 1);
          to.rows.splice(index, 0, ...block);
          if (!isNew) for (const row of block) left.add(row);
          isUnclear ||= !isNew && to === from && Math.abs(index - at) < 1.5 * block.length;
          log.push(
            `${isNew ? "add" : "move"} ${block.length} rows from ${id} to ${to.key} at ${index}`,
          );
        } else if (kind === 0) {
          const row = `new${(made += 1)}`;
          const index = next(own.rows.length + 1);
          own.rows.splice(index, 0, row);
          log.push(`insert ${row} in ${own.key} at ${index}`);
        } else if (kind === 1 && id !== undefined) {
          take(m, id);
          left.add(id);
          log.push(`delete ${id}`);
        } else if (kind === 2) {
          // Another one in its place among the groups, with all that is in it.
          const at = teams.indexOf(own);
          const to = next(teams.length);
          if (teams[to]!.top !== own.top) continue;
          teams.splice(to, 0, ...teams.splice(at, 1));
          left.add(idOf(own));
          for (const row of own.rows) left.add(row);
          log.push(`group ${own.key} from ${at} to ${to}`);
        } else if (kind === 3) {
          const group: Team = { key: `n${(made += 1)}`, top: own.top, rows: [] };
          group.rows = Array.from({ length: 1 + next(6) }, (_, i) => `${group.key}-${i}`);
          teams.splice(teams.indexOf(own), 0, group);
          log.push(`new group ${group.key} before ${own.key}`);
        } else if (id !== undefined) {
          const to = next(2) === 0 ? other : teams.find(({ rows }) => rows.includes(id))!;
          const index = next(to.rows.length);
          take(m, id);
          to.rows.splice(index, 0, id);
          left.add(id);
          log.push(`move ${id} to ${to.key} at ${index}`);
        }
      }
      // A group without rows is no group.
      for (const each of teams.filter(({ rows }) => rows.length === 0)) {
        left.add(idOf(each));
        teams.splice(teams.indexOf(each), 1);
      }
      await m.tell();
    }
    stop();
    changed += 1;
    const top = grid.getSnapshot().viewport.scrollTop;
    // At the very top new rows show.
    if (scrollTop === 0) {
      if (top !== 0) problems.push(`it left the top (after ${log.at(-1)})`);
      continue;
    }
    if (wasAtEnd) continue;
    const whole = order.filter((id) => {
      const { y, height } = before.get(id)!;
      return y >= -0.01 && y + height <= shown * rowHeight + 0.01;
    });
    const isThere = (id: string): boolean =>
      !left.has(rowOf(id)) && grid.getRenderRow(id) !== undefined;
    const steady = whole.find(isThere);
    if (steady === undefined || lost.has(steady) || isUnclear) continue;
    // When rows come into view above it, they are the first ones for what lands after that.
    const isBare = (at: ReturnType<typeof m.painted>): boolean =>
      [...at].every(([id, { y }]) => y < 0 || y >= at.get(steady)!.y || whole.includes(id));
    const until = windows.findIndex((at) => !at.has(steady) || !isBare(at));
    const after = windows.at(until) ?? before;
    const isClosedDetail = (id: string): boolean =>
      id !== rowOf(id) && grid.getRenderRow(id) === undefined;
    const isSteady = (id: string): boolean =>
      after.has(id) && Math.abs(after.get(id)!.y - before.get(id)!.y) < 0.5;
    if (isSteady(steady)) {
      judged += 1;
      continue;
    }
    // The next row takes the place of a detail that closes.
    if (whole.slice(0, whole.indexOf(steady)).some((id) => isClosedDetail(id))) continue;
    const indexOf = (id: string): number | undefined => internalOf(grid)._displayRows().indexOf(id);
    // What went can have gone past as few of its neighbours as went themselves, or none of them is drawn, as above
    // the last rows of a group. Then nothing on screen says which of them went, and the first one is right as well.
    const first = whole.find((id) => indexOf(id) !== undefined)!;
    const home = homes.get(rowOf(first))!;
    const went = left.has(home) ? home : rowOf(first);
    const kin = order.filter(
      (id) => homes.get(id) === homes.get(went) && indexOf(id) !== undefined,
    );
    const gone = kin.filter((id) => left.has(id));
    const passed = kin.filter(
      (id) =>
        !left.has(id) && order.indexOf(id) < order.indexOf(went) !== indexOf(id)! < indexOf(went)!,
    );
    const isHidden = !before.has(went) || passed.length <= gone.length;
    if (isHidden && isSteady(first)) continue;
    problems.push(
      `${steady} went from ${before.get(steady)!.y} to ${after.get(steady)?.y}, and ${first} is ${isSteady(first) ? "" : "not "}followed (after ${log.at(-1)})`,
    );
  }
  m.h.destroy();
  return problems.length === 0 ? [] : [`seed ${seed}, ${shown} rows shown`, ...problems, ...log];
};

/** Each found a fault once. */
const FIXED: readonly (readonly [seed: number, kind: string])[] = [
  // Two neighbours changed places, one of them out of view: the view went by neither.
  [2, "live"],
  [910_083, "polled"],
  [269, "polled, two levels"],
  // One detail got as much higher as another one got lower, and the rows between them were drawn where they were.
  [5_046, "live"],
  // A new group above moved all by one, and one that went up by one looked as if it had stayed.
  [910_033, "polled"],
  // 23 rows went up by 36 places, and 14 of those that they passed were drawn.
  [910_207, "polled, many rows at once"],
  // A list that is too long for the browser, in several steps.
  [910_112, "polled"],
  [910_125, "polled, two levels"],
];

describe("T-VZ-18 what is on screen keeps its place in a grouped list, whatever happens to the list", () => {
  for (const [name, options] of [
    ["polled", { mode: "polled" }],
    ["live", { mode: "live" }],
    ["deferred", { mode: "deferred" }],
    ["polled, two levels", { mode: "polled", isDeep: true }],
    ["polled, many rows at once", { mode: "polled", isBulk: true }],
  ] as const) {
    it(`stays (${name})`, async () => {
      const seeds = ONE
        ? [Number(ONE)]
        : [
            ...FIXED.flatMap(([seed, kind]) => (kind === name ? [seed] : [])),
            ...Array.from({ length: RUNS }, (_, i) => FROM + i),
          ];
      changed = judged = 0;
      // Side by side: each has a clock of its own, and mostly waits for promises.
      const all: string[][] = [];
      const queue = [...seeds];
      const work = async (): Promise<void> => {
        for (let seed = queue.shift(); seed !== undefined; seed = queue.shift()) {
          all.push(await run(seed, options));
        }
      };
      await Promise.all(Array.from({ length: 20 }, work));
      const failed = all.filter((each) => each.length > 0);
      if (failed.length > 0 || ONE || process.env.BMESH_GROUP_PLACE_RUNS) {
        const lines = failed.slice(0, 12).map((each) => each.slice(0, 2).join(": "));
        console.info(
          `${name}: ${failed.length} of ${seeds.length} failed, ${judged} of ${changed} judged\n${lines.join("\n")}`,
        );
      }
      expect(failed.sort((a, b) => a.length - b.length)[0] ?? []).toEqual([]);
      if (!ONE) expect(judged / changed).toBeGreaterThan(0.6);
    }, 300_000);
  }
});
