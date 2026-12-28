/**
 * T-ED-35: random edits, scrolls and changes of a colleague around saved rows that stay where they are, against
 * a server of its own (`held-rows.harness.ts`): pages of one block, pages that are cut short, few blocks kept,
 * counts that are missing or about, cursors, and live patches or none.
 *
 * In every window that the grid publishes: no row twice; between two rows that nobody saved nothing is missing;
 * and, but for the scroll of the user, the offset goes by the shift of more than half of the rows on screen, or
 * stays (INV-24), whoever moved them. At the end the list is the server's, place by place, and can be reached to
 * its last row.
 *
 * `BMESH_HELD_SEED` repeats one sequence, `BMESH_HELD_FROM` and `BMESH_HELD_RUNS` choose others,
 * `BMESH_HELD_KIND` one kind. `BMESH_HELD_TRACE=1` prints each window that is published, and what was read.
 */
import { describe, expect, it } from "vitest";
import { mountHeld, onlyOpen, HEIGHT } from "./held-rows.harness";
import { internalOf } from "../internal-api";

const RUNS = Number(process.env.BMESH_HELD_RUNS ?? 60);
const FROM = Number(process.env.BMESH_HELD_FROM ?? 1);
const ONE = process.env.BMESH_HELD_SEED;
const KIND = process.env.BMESH_HELD_KIND;
const TRACE = process.env.BMESH_HELD_TRACE !== undefined;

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
  readonly live: boolean;
  /** A colleague changes the list, and without live patches nobody says so: there can be gaps then. */
  readonly isShared?: boolean;
  /** Now and then the server is down, or a page fails. */
  readonly fails?: boolean;
  /** Now and then a row gets another id, as one that the app had named itself. */
  readonly renames?: boolean;
  readonly options?: Parameters<typeof mountHeld>[0];
}
/** A grid without any read-ahead is not what an app has: here it is one row (T-BC-51 is the other case). */
const NO_COUNT = { count: "none", grid: { prefetchRows: 1 } } as const;
const KINDS: readonly Kind[] = [
  { name: "polled", live: false },
  { name: "live", live: true },
  { name: "polled, pages of one block", live: false, options: { maxPageSize: 5 } },
  { name: "live, pages of one block", live: true, options: { maxPageSize: 5 } },
  { name: "polled, a page is cut short", live: false, options: { cap: 7 } },
  { name: "live, a page is cut short", live: true, options: { cap: 7 } },
  { name: "polled, few blocks kept", live: false, options: { maxBlocks: 4 } },
  { name: "live, few blocks kept", live: true, options: { maxBlocks: 4 } },
  { name: "polled, no count", live: false, options: NO_COUNT },
  { name: "live, no count", live: true, options: NO_COUNT },
  { name: "polled, about counted", live: false, options: { count: "approximate" } },
  { name: "live, about counted", live: true, options: { count: "approximate" } },
  { name: "polled, by cursor", live: false, options: { ...NO_COUNT, pagination: "cursor" } },
  { name: "polled, with a colleague", live: false, isShared: true },
  {
    name: "polled, a colleague, no count",
    live: false,
    isShared: true,
    options: { ...NO_COUNT, maxPageSize: 5 },
  },
];

/** Each kind, and each once more with requests that fail. */
const RANDOM: readonly Kind[] = KINDS.flatMap((kind) => [
  kind,
  { ...kind, name: `${kind.name}, reads fail`, fails: true },
  ...(kind.live ? [{ ...kind, name: `${kind.name}, new ids`, renames: true }] : []),
]);

const run = async (seed: number, kind: Kind): Promise<string[]> => {
  const next = random(seed);
  /** What fails has numbers of its own: a seed without it stays what it was. */
  const luck = random(seed + 0x2f6e2b1);
  const pick = <T>(items: readonly T[]): T => items[next(items.length)]!;
  const { live } = kind;
  const SHOWN = 6;
  const h = await mountHeld({
    rows: 70,
    live,
    block: pick([5, 5, 10]),
    prefetch: next(2),
    shown: SHOWN,
    ...kind.options,
  });
  const { api, server, session } = h;
  const log: string[] = [];
  const problems: string[] = [];
  const say = (what: string): void => {
    if (problems.length < 4) problems.push(`${what} (after ${log.length}: ${log.at(-1)})`);
  };
  /** Saved since the list was read as a whole: these may be elsewhere. */
  const saved = new Set<string>();
  const typed = { id: "", text: "" };
  /** Rows that have another id now, by the old one. */
  const renamed = new Map<string, string>();
  /** Another query was asked for: until its answer the rows of before are on screen. */
  let isAsking = false;
  const isBusy = (id: string): boolean => session.getView().editor?.rowId === id || h.saves.has(id);
  // Every published window, not only the last one of a step.
  // The rows on screen keep their place in pixels, but for the scroll (DV-12-64, INV-24).
  /** The rows of the last window, also those just out of view, with their index. */
  let was: { ids: Map<string, number>; top: number } = { ids: new Map(), top: 0 };
  /** What the user scrolled and the grid has not published. */
  let scrolled = 0;
  const steady = (): void => {
    const { rowIdByIndex, rowsStartIndex, viewport } = api.getSnapshot();
    const { scrollTop: top } = viewport;
    const ids = new Map<string, number>();
    rowIdByIndex.forEach((id, i) => {
      if (!id.startsWith("root#")) ids.set(id, rowsStartIndex + i);
    });
    /**
     * More than half of the rows on screen went by this many places, those that are gone counted in: 0 when no
     * shift has so many. Undefined when it depends on rows that are not drawn any more.
     */
    const shiftAt = (from: number): number | undefined => {
      const seen = [...was.ids].filter(
        ([, at]) => at * HEIGHT >= from && (at + 1) * HEIGHT <= from + SHOWN * HEIGHT,
      );
      const shifts = seen.flatMap(([id, at]) => (ids.has(id) ? [ids.get(id)! - at] : []));
      const alike = (by: number): number => shifts.filter((each) => each === by).length;
      // Only rows that were saved: they can be drawn beside a block that has none of them, and have no place then.
      if (seen.every(([id]) => saved.has(id))) return undefined;
      const by = shifts.find((each) => alike(each) * 2 > seen.length);
      const lost = seen.length - shifts.length;
      const isOpen = Math.max(0, ...shifts.map(alike)) + lost > seen.length / 2;
      return by ?? (isOpen ? undefined : 0);
    };
    const isRight = (by: number): boolean => {
      const shift = shiftAt(was.top + by);
      return shift === undefined || Math.abs(top - was.top - by - shift * HEIGHT) < 1;
    };
    // At the ends of the list there is no room to give. Without a count it ends with what was read.
    const size = Math.min(internalOf(api)._displayRows().size(), server.list().length);
    const isEnd =
      was.ids.size === 0 || top === 0 || was.top === 0 || top >= (size - SHOWN - 1) * HEIGHT;
    if (isRight(0)) {
      // Whatever moved, it was the list.
    } else if (isRight(scrolled) || isEnd || isAsking) scrolled = 0;
    else {
      const [from, to] = [was.ids, ids].map((all) => [...all].map(([id, at]) => `${id} ${at}`));
      say(
        `from ${was.top / HEIGHT} to ${top / HEIGHT}, ${scrolled}: ${from!.join()} to ${to!.join()}`,
      );
    }
    was = { ids, top };
  };
  let traced = "";
  let readBefore = 0;
  const trace = (): void => {
    const { scrollTop } = api.getSnapshot().viewport;
    const reads = server.log.slice(readBefore).map((r) => `${r.reason} ${r.offset}+${r.limit}`);
    readBefore = server.log.length;
    const line = `${log.length} ${log.at(-1)} | ${scrollTop / HEIGHT}: ${h.screen().join()} | ${reads.join("; ")}`;
    if (line !== traced) console.info(line);
    traced = line;
  };
  api.subscribe(() => {
    if (TRACE) trace();
    if (!kind.isShared) steady();
    const ids = h.screen().filter((id) => id !== "-");
    for (const [id, next_] of renamed) {
      if (ids.includes(id) && ids.includes(next_)) say(`${id} is on screen as ${next_} too`);
    }
    if (new Set(ids).size < ids.length) say(`a frame with a double: ${h.screen().join()}`);
    // With live patches the grid hears of a change one frame later.
    if (!live && !kind.isShared && !isAsking) contiguous("a frame with ");
  });
  const quiet = (): boolean => server.asks.length === 0;
  /** No scroller goes past the end of the list, and that of one without a count is what was read. */
  const lastTop = (): number => Math.max(0, internalOf(api)._displayRows().size() - SHOWN);
  const land = async (): Promise<void> => {
    await h.settle();
    for (let i = 0; i < 40 && !quiet(); i += 1) {
      server.asks[0]!.answer();
      await h.settle();
    }
  };
  /** Between two rows on screen that nobody saved nothing is missing. */
  const contiguous = (when = ""): void => {
    if (!quiet()) return;
    // The page that has a colleague's row failed: the grid says so, and shows the rows of before (INV-15).
    if (live && kind.fails && saysFailed()) return;
    const { sort, filter } = api.getState();
    const query = { sort, filter, range: { kind: "offset", offset: 0, limit: 1 } } as never;
    const rest = server
      .list(query)
      .map(({ id }) => id)
      .filter((id) => !saved.has(id));
    let last: string | undefined;
    const screen = h.screen();
    for (const id of screen) {
      if (saved.has(id)) continue;
      if (id === "-") {
        last = undefined;
        continue;
      }
      const at = rest.indexOf(id);
      if (at < 0) say(`${id} is not in the list`);
      if (last !== undefined && rest[at - 1] !== last)
        say(`${when}a gap before ${id}: ${screen.join()}`);
      last = id;
    }
  };
  const editorKept = (): void => {
    if (typed.id === "") return;
    if (session.getView().editor?.rowId !== typed.id || session.getDraft() !== typed.text) {
      say(`the editor of ${typed.id} with "${typed.text}" is gone`);
      typed.id = "";
    }
  };
  const up = async (): Promise<void> => {
    log.push("the server is up");
    server.state.isDown = false;
    api.retry();
    await h.settle();
  };
  /** At rest the grid asks for nothing, whatever failed before (INV-1). A row in doubt has pauses of its own. */
  const rested = async (): Promise<void> => {
    const count = (): number =>
      server.log.filter(({ reason }) => reason !== "aux resolve-row").length;
    const before = count();
    for (let i = 0; i < 3; i += 1) await h.settle();
    if (count() > before) say(`${count() - before} requests at rest`);
  };
  const rename = async (): Promise<void> => {
    const previousRow = server.all()[luck(server.all().length)]!;
    const { id } = previousRow;
    if (renamed.has(id)) return;
    // Rows of one rank keep their order.
    const row = { ...previousRow, id: `${id.split(".")[0]}.${log.length + 1}` };
    log.push(`${id} is ${row.id}`);
    const all = server.all() as (typeof row)[];
    all[all.indexOf(previousRow)] = row;
    renamed.set(id, row.id);
    // Until the list was read it has the old one.
    saved.add(id).add(row.id);
    h.channel.push([{ kind: "row-update", rowId: id, row, previousRow }]);
    await h.settle();
    if (luck(2) === 0) await h.second();
  };
  /** The grid says that a page on screen failed, or that all of them did (INV-15). */
  const saysFailed = (): boolean => {
    const { queryState } = api.getSnapshot();
    return (
      queryState.kind === "error" ||
      ("blockError" in queryState && queryState.blockError !== undefined)
    );
  };
  /** Nothing is on its way and nothing failed: no place is blank, and the last row can be reached. */
  const filled = (): void => {
    if (!quiet() || server.state.isDown || saysFailed()) return;
    const screen = h.screen();
    if (screen.includes("-")) say(`blank, and nothing is asked for: ${screen.join()}`);
    // Without live patches nobody tells of a colleague's row, nor where a saved one went.
    if (kind.isShared || api.getSnapshot().viewport.scrollTop / HEIGHT < lastTop()) return;
    const isElse = (id: string): boolean => !saved.has(id);
    const last = server
      .list()
      .filter(({ id }) => isElse(id))
      .at(-1)?.id;
    if (last !== undefined && screen.some(isElse) && !screen.includes(last)) {
      say(`the list ends at ${screen.join()}, before ${last}, and nothing is asked for`);
    }
  };
  const step = async (): Promise<void> => {
    const before = server.log.length;
    if (kind.renames && luck(5) === 0) await rename();
    const again = kind.renames ? [...renamed.values()].filter((id) => server.row(id)) : [];
    if (again.length > 0 && luck(4) === 0) {
      // A colleague's change under the new id, also of a row that is still edited or saved under the old one.
      const id = again[luck(again.length)]!;
      log.push(`${id} has a note`);
      server.change(id, { note: `c${log.length}` });
    }
    if (kind.fails && luck(6) === 0) {
      if (server.state.isDown) await up();
      else log.push("the server is down");
      server.state.isDown = log.at(-1)!.endsWith("down");
    }
    const kindOf = next(12);
    const rows = h.screen().filter((id) => id !== "-");
    if (kindOf <= 2 && rows.length > 0) {
      const id = pick(rows);
      const column = pick(["rank", "rank", "rank", "note", "state"] as const);
      const value =
        column === "rank"
          ? `${next(70)}.${1 + next(9)}`
          : column === "note"
            ? `n${next(99)}`
            : pick(["open", "done"]);
      if (h.saves.has(id)) return;
      typed.id = "";
      const old = session.getView().editor;
      if (old) session.cancel();
      if (!h.open(id, column, value)) return;
      log.push(`save ${id}.${column}=${value}`);
      saved.add(id);
      await session.commit("enter");
      if (next(3) > 0) h.saves.get(id)?.ok();
    } else if (kindOf === 3 && rows.length > 0) {
      const id = pick(rows);
      typed.id = "";
      if (session.getView().editor) session.cancel();
      if (!h.open(id, "note", `t${log.length}`)) return;
      log.push(`open ${id}`);
      Object.assign(typed, { id, text: `t${log.length - 1}` });
    } else if (kindOf === 4) {
      log.push("close");
      typed.id = "";
      session.cancel();
    } else if (kindOf === 5) {
      const id = pick([...h.saves.keys()]);
      if (id === undefined) return;
      const isLost = next(6) === 0;
      log.push(`${isLost ? "fail" : "answer"} ${id}`);
      if (isLost) h.saves.get(id)!.fail();
      else h.saves.get(id)?.ok();
    } else if (kindOf === 6 && (live || kind.isShared)) {
      const row = pick(server.all());
      const what = next(3);
      if (what === 0) {
        log.push("insert");
        server.change(`k${1000 + log.length}`, { rank: `${next(70)}.55` });
      } else if (!saved.has(row.id) && !isBusy(row.id)) {
        log.push(`${what === 1 ? "delete" : "move"} ${row.id}`);
        if (what === 2) server.change(row.id, { rank: `${next(70)}.77` });
        else if (server.all().length > 50) server.change(row.id, null);
      }
    } else if (kindOf === 7) {
      server.state.isSlow = !server.state.isSlow;
      log.push(server.state.isSlow ? "slow" : "fast");
    } else if (kindOf === 8 && !quiet()) {
      log.push("a page");
      const { isDown } = server.state;
      server.state.isDown ||= kind.fails === true && luck(4) === 0;
      if (server.state.isDown) log.push("which fails");
      pick(server.asks).answer();
      server.state.isDown = isDown;
    } else if (kindOf === 9 && next(5) === 0) {
      if (server.state.isDown) await up();
      const isOn = api.getState().filter === undefined;
      log.push(`filter ${isOn}`);
      isAsking = true;
      api.setFilter(isOn ? onlyOpen : undefined);
      await land();
      isAsking = false;
      saved.clear();
      for (const id of h.saves.keys()) saved.add(id);
    } else {
      const max = lastTop();
      const now = api.getSnapshot().viewport.scrollTop / HEIGHT;
      const to = next(5) === 0 ? next(max + 1) : Math.max(0, Math.min(max, now + next(11) - 4));
      log.push(`scroll ${to}`);
      scrolled = to * HEIGHT - api.getSnapshot().viewport.scrollTop;
      await h.scroll(to);
    }
    await h.settle();
    if (!kind.isShared) contiguous();
    editorKept();
    await rested();
    filled();
    const asked = server.log.length - before;
    if (asked > 40) say(`${asked} requests in one step`);
  };
  for (let i = 0; i < 45 && problems.length === 0; i += 1) {
    await step();
    if (quiet()) scrolled = 0;
  }

  if (problems.length === 0) {
    log.push("the end");
    server.state.isSlow = false;
    if (kind.fails) await up();
    session.cancel();
    await land();
    for (const id of Array.from(h.saves.keys())) h.saves.get(id)?.ok();
    await land();
    if (kind.renames) await h.second();
    await land();
    if (kind.isShared) {
      api.refresh();
      await land();
    }
    // Far away and back, so that rows load: then every place is the server's.
    const last = Math.max(0, server.list().length - SHOWN - 2);
    const before = server.log.length;
    for (const to of [0, last, 0]) {
      for (let row = to; row >= 0 && row <= last; row += to === 0 ? 5 : -5) {
        scrolled = Math.min(row, lastTop()) * HEIGHT - api.getSnapshot().viewport.scrollTop;
        await h.scroll(Math.min(row, lastTop()));
        if (kind.fails) api.retry(); // what failed waits for the user
        await land();
      }
    }
    if (server.log.length > before) {
      for (let row = 0; row <= last; row += 4) {
        scrolled = Math.min(row, lastTop()) * HEIGHT - api.getSnapshot().viewport.scrollTop;
        await h.scroll(Math.min(row, lastTop()));
        if (kind.fails) api.retry();
        await land();
        const [screen, wanted] = [h.screen().join(), h.wanted().join()];
        if (screen !== wanted) say(`at ${row}: ${screen}, not ${wanted}`);
      }
    }
  }
  api.destroy();
  return problems.length === 0 ? [] : [`seed ${seed} ${kind.name}`, ...problems, ...log];
};

/** Each found a fault once. */
const FIXED: readonly (readonly [seed: number, kind: string, readsAhead?: false])[] = [
  // A row that was saved before the filter changed was taken out of rows that were read after that.
  [1_500_122, "polled"],
  [1_500_122, "polled, pages of one block"],
  [1_500_139, "polled, about counted"],
  [800_010, "polled"],
  // The first place on screen was above the rows that were published, when a held row went above it.
  [800_053, "live, about counted"],
  // The answer of a save moved a row that was not loaded.
  [1_500_124, "live"],
  [1_500_124, "live, no count", false],
  // A row that was not loaded moved in, and the block behind it was cut one row too far.
  [3_100_057, "live, pages of one block"],
  [3_100_073, "live, no count", false],
  [3_200_019, "live"],
  [3_600_055, "polled, a page is cut short"],
  [5_000_208, "live, about counted"],
  // The same with the block before it, after a row that was not loaded had left.
  [5_000_269, "live, few blocks kept"],
  [5_000_269, "live, about counted"],
  // The rows on screen were out of date, and were not read again as long as a held row was in view.
  [6_300_207, "live, about counted"],
  // Two held rows changed places at the top of the screen.
  [40_100_054, "polled, about counted"],
  // A colleague moved a row in above, while nothing was held (INV-24).
  [3_800_062, "live, no count", false],
  [3_900_087, "live, no count", false],
  [3_900_157, "live, no count", false],
  [8_000_056, "live, no count", false],
  // The first row went two places on, and the next one, which moved too, none.
  [40_200_461, "live, a page is cut short"],
  [40_300_136, "live, no count"],
  // The row that moved was saved after its page was asked for.
  [40_200_442, "polled"],
  // A second save of a row that is not loaded was compared with an old copy, as if nothing had changed.
  [40_400_369, "polled, no count"],
  [40_400_369, "polled, by cursor"],
  // A row that is edited stood beside a wrong neighbour when the rows around it had to load.
  [40_300_153, "polled, no count"],
  [41_000_178, "polled, a page is cut short"],
  [41_000_456, "polled, no count"],
  [41_000_478, "polled"],
  [41_100_214, "polled, no count"],
  [41_100_267, "polled"],
  [41_100_594, "polled, no count"],
  // Rows that were held at the end of a list that could not go on.
  [5_000_137, "live, no count"],
  [6_300_188, "live, no count"],
  [7_100_136, "live, no count"],
  [7_200_256, "live, no count"],
  // A page failed, and the next one of its plan had the list read again, in every frame.
  [53, "polled, a colleague, no count, reads fail"],
  // A row with a new id was in an old page and in the new one beside it.
  [120_100_994, "live, new ids"],
  // A place that was emptied at the edge of an old page was not asked for.
  [160_000_204, "polled"],
  // The first row on screen was edited, and the view did not go by it when a row above it left.
  [160_100_334, "polled, pages of one block"],
  // A row was in two pages, and its old place in one of them counted as filled.
  [160_000_296, "polled, a colleague, no count"],
  [160_100_174, "polled, with a colleague, reads fail"],
  // The held rows went with a page, and the place that came on screen then was not asked for.
  [160_200_088, "live, pages of one block, new ids"],
  // The end of a list without a count, with a held row as its last one.
  [160_100_466, "polled, no count"],
  // A row that is edited stood beside one that was only drawn there, and followed it to its real place.
  [160_100_337, "polled, pages of one block"],
  // The step of a held row came while pages were read as one: one of them was from before it.
  [120_100_690, "live, new ids"],
  // A held row was drawn and in no loaded page: it was left out, and three of six rows counted as most of them.
  [77_300_062, "live, about counted"],
  [77_300_062, "live, about counted, new ids"],
];

describe("T-ED-35 a saved row and the rows around it, against a server of its own", () => {
  for (const [seed, name, readsAhead] of ONE ? [] : FIXED) {
    it(`stays right (seed ${seed}, ${name})`, async () => {
      const kind = RANDOM.find((each) => each.name === name)!;
      // As it was found.
      const grid = readsAhead === false ? { grid: { prefetchRows: 0 } } : {};
      expect(await run(seed, { ...kind, options: { ...kind.options, ...grid } })).toEqual([]);
    });
  }
  for (const kind of RANDOM.filter(({ name }) => KIND === undefined || name === KIND)) {
    it(`no gap, no double, no lost editor (${kind.name})`, async () => {
      const failed: string[][] = [];
      const seeds = ONE ? [Number(ONE)] : Array.from({ length: RUNS }, (_, i) => FROM + i);
      for (const seed of seeds) {
        const problems = await run(seed, kind);
        if (problems.length > 0) failed.push(problems);
      }
      if (failed.length > 0) {
        console.info(
          `${kind.name}: ${failed.length} of ${seeds.length} failed\n${failed
            .map((each) => each.slice())
            .sort((a, b) => a.length - b.length)
            .slice(0, 8)
            .map((each) => each.slice(0, 2).join(": "))
            .join("\n")}`,
        );
      }
      expect(failed.sort((a, b) => a.length - b.length)[0] ?? []).toEqual([]);
    }, 120_000);
  }
});
