/**
 * T-LV-90: a live value is in every copy of a row of a group, also when an answer that was read before it
 * lands after it. A model of the server of its own: requests are answered by hand, in any order, with the
 * rows of when they were sent or of when they are answered.
 */
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { err, gridError, ok } from "../adapter/errors";
import type { FilterExpr, Query, Range } from "../adapter/query";
import { createGrid } from "../grid/create-grid";
import type { GridApi } from "../grid/grid-api";
import { groupKeyId, type GroupRow, type GroupScopePart } from "../grouping/group-rows";
import type { LivePatch, PatchObserver } from "../live/patch";
import { Clock, prng } from "./soak.harness";

interface Row {
  readonly id: string;
  readonly region: string;
  readonly desk: string;
  /** No query of this test names it. */
  readonly v: number;
}
type Path = readonly GroupScopePart<Row>[];
interface Pending {
  readonly path: Path;
  readonly sent: readonly Row[];
  answer(rows: readonly Row[]): void;
  isOpen: boolean;
}

const FIELDS = ["region", "desk"] as const;
type GroupField = (typeof FIELDS)[number];

/** The path that a query for the rows of a group carries in its filter. */
const pathIn = (filter: FilterExpr<Row> | undefined): { field: GroupField; key: string }[] => {
  if (!filter) return [];
  if (filter.kind === "and") return filter.children.flatMap(pathIn);
  if (filter.kind !== "predicate") throw new Error(filter.kind);
  const { field, value } = filter.predicate;
  return [{ field: field as GroupField, key: String(value) }];
};

class Desk {
  rows: Row[];
  readonly pending: Pending[] = [];
  private readonly observers = new Set<PatchObserver<Row>>();
  private outbox: LivePatch<Row>[][] = [];
  constructor(
    rows: readonly Row[],
    readonly native: boolean,
    readonly inline: boolean,
  ) {
    this.rows = [...rows];
  }

  private respond(q: Query<Row>, at: Path, range: Range, from: readonly Row[]) {
    if (range.kind !== "offset") throw new Error("offset only");
    const { offset, limit } = range;
    const scope = [...at, ...pathIn(q.filter)];
    const mine = from.filter((r) => scope.every((p) => r[p.field as GroupField] === p.key));
    const fields = (q.groupBy ?? []).map(({ field }) => field as GroupField);
    const depth = at.length;
    const field = fields[depth];
    if (field === undefined) {
      return {
        kind: "flat",
        rows: mine.slice(offset, offset + limit),
        totalCount: mine.length,
      } satisfies GetRowsResponse<Row>;
    }
    const groupsOf = (rows: readonly Row[], path: Path, level: number): GroupRow<Row>[] => {
      const by = fields[level]!;
      return [...new Set(rows.map((r) => r[by]))].sort().map((key) => {
        const own = [...path, { field: by, key }];
        const members = rows.filter((r) => r[by] === key);
        const isLeaf = level === fields.length - 1;
        return {
          kind: "group",
          id: `group:${own.map((p) => `${p.field}:${groupKeyId(p.key)}`).join("|")}`,
          level,
          field: by,
          key,
          path: own,
          rowCount: members.length,
          aggregations: {},
          ...(isLeaf
            ? {}
            : { childCount: new Set(members.map((r) => r[fields[level + 1]!])).size }),
          ...(this.inline
            ? {
                children: isLeaf
                  ? { kind: "rows" as const, rows: members }
                  : { kind: "groups" as const, groups: groupsOf(members, own, level + 1) },
              }
            : {}),
        };
      });
    };
    const groups = groupsOf(mine, at, depth);
    return {
      kind: "grouped",
      groups: groups.slice(offset, offset + limit),
      groupCount: groups.length,
      totalCount: mine.length,
    } satisfies GetRowsResponse<Row>;
  }

  adapter(): Adapter<Row> {
    const ask = (q: Query<Row>, path: Path, range: Range, signal?: AbortSignal) =>
      new Promise<GetRowsResult<Row>>((resolve) => {
        const own: Pending = {
          path,
          sent: this.rows,
          isOpen: true,
          answer: (rows) => {
            own.isOpen = false;
            this.pending.splice(this.pending.indexOf(own), 1);
            resolve(ok(this.respond(q, path, range, rows)));
          },
        };
        this.pending.push(own);
        signal?.addEventListener("abort", () => {
          if (!own.isOpen) return;
          own.isOpen = false;
          this.pending.splice(this.pending.indexOf(own), 1);
          resolve(err(gridError("aborted", "aborted")));
        });
      });
    return {
      capabilities: defaultInMemoryCapabilities("offset"),
      columns: [
        { id: "region", field: "region", type: "string" },
        { id: "desk", field: "desk", type: "string" },
        { id: "v", field: "v", type: "number" },
      ],
      getRows: (q, ctx) => ask(q, [], q.range, ctx?.signal),
      ...(this.native ? { getGroupChildren: (r) => ask(r.query, r.path, r.range, r.signal) } : {}),
      subscribe: (observer) => {
        this.observers.add(observer);
        return () => void this.observers.delete(observer);
      },
    };
  }

  /** The new row is there at once; its patch goes out with the next `deliver`. */
  change(id: string, next: Partial<Row>, kind: "cell-update" | "row-update"): void {
    const before = this.rows.find((r) => r.id === id)!;
    const row = { ...before, ...next };
    this.rows = this.rows.map((r) => (r === before ? row : r));
    this.outbox.push(
      kind === "row-update"
        ? [{ kind, rowId: id, row, previousRow: before }]
        : Object.keys(next).map((field) => ({
            kind,
            rowId: id,
            field: field as keyof Row,
            value: row[field as keyof Row],
            previousValue: before[field as keyof Row],
          })),
    );
  }
  /** Patches keep their order; `count` of them arrive. */
  deliver(count = this.outbox.length): void {
    for (const patches of this.outbox.splice(0, count))
      for (const o of this.observers) o.onPatches?.(patches);
  }
  async answerAll(clock: Clock): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      await clock.run(100);
      if (this.pending.length === 0 && i > 20) return;
      while (this.pending.length > 0) this.pending[0]!.answer(this.rows);
    }
    throw new Error("It never rests.");
  }
}

const open = (
  desk: Desk,
  groupBy: readonly GroupField[],
  clock: Clock,
  maxBlocks = 100,
): GridApi<Row> =>
  createGrid<Row>({
    adapter: desk.adapter(),
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: 20,
    initialViewport: { containerHeight: 20 * 30, rowHeight: 20 },
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      groupBy: groupBy.map((field) => ({ field })),
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    } as never,
    blockCache: { blockSize: 4, maxBlocks },
  });

const makeRows = (count: number, prefix = "r"): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    region: `R${i % 3}`,
    desk: `D${i % 2}`,
    v: 0,
  }));
const groupIds = (grid: GridApi<Row>): string[] =>
  grid.getSnapshot().rows.flatMap((r) => (r.kind === "group" ? [r.rowId] : []));
const wrong = (desk: Desk, grid: GridApi<Row>): string[] =>
  grid.getLoadedRows().flatMap((row) => {
    const own = desk.rows.find((r) => r.id === row.id);
    // What the cells show: a patch changes the row without a new snapshot.
    const shown = grid.getRow(row.id) ?? row;
    return JSON.stringify(own) === JSON.stringify(shown)
      ? []
      : [`${JSON.stringify(shown)} for ${JSON.stringify(own)}`];
  });

describe("T-LV-90 a live value and the answers on their way for the rows of a group", () => {
  for (const kind of ["cell-update", "row-update"] as const) {
    it(`an answer that was read before a ${kind} does not put the old value back`, async () => {
      const clock = new Clock();
      const desk = new Desk(makeRows(9), true, false);
      const grid = open(desk, ["region"], clock);
      await desk.answerAll(clock);
      grid.toggleGroup(groupIds(grid)[0]!);
      await desk.answerAll(clock);
      grid.refresh();
      await clock.run(20);
      const list = desk.pending.find(({ path }) => path.length === 0)!;
      const rows = desk.pending.find(({ path }) => path.length === 1)!;
      desk.change("r0", { v: 7 }, kind);
      desk.deliver();
      await clock.run(20);
      expect(grid.getRow("r0")?.v).toBe(7);
      list.answer(list.sent);
      rows.answer(rows.sent);
      await Clock.drain();
      expect(grid.getRow("r0")?.v).toBe(7);
    });

    it(`children that came with their group before a ${kind} show the new value once it opens`, async () => {
      const clock = new Clock();
      const desk = new Desk(makeRows(9), true, true);
      const grid = open(desk, ["region", "desk"], clock);
      await clock.run(20);
      // While the list of groups is on its way, and again when it is here.
      const [list] = desk.pending;
      desk.change("r0", { v: 5 }, kind);
      desk.deliver();
      await clock.run(20);
      if (list!.isOpen) list!.answer(list!.sent);
      await desk.answerAll(clock);
      desk.change("r3", { v: 7 }, kind);
      desk.deliver();
      await clock.run(20);
      await desk.answerAll(clock);
      grid.expandAllGroups();
      await desk.answerAll(clock);
      expect([grid.getRow("r0")?.v, grid.getRow("r3")?.v]).toEqual([5, 7]);
    });
  }

  // The test above changes another row later, which marks all inline children as old by itself.
  for (const kind of ["cell-update", "row-update"] as const) {
    it(`children that come with a list that was read before a ${kind}, the last one, show its value`, async () => {
      const clock = new Clock();
      const desk = new Desk(makeRows(9), true, true);
      const grid = open(desk, ["region", "desk"], clock);
      await clock.run(20);
      const [list] = desk.pending;
      desk.change("r0", { v: 5 }, kind);
      desk.deliver();
      await clock.run(20);
      list!.answer(list!.sent);
      await clock.run(100);
      grid.expandAllGroups();
      await desk.answerAll(clock);
      expect(grid.getRow("r0")?.v).toBe(5);
    });
  }

  const [from, to] = (process.env.SOAK_SEEDS ?? "1-150").split("-").map(Number) as [number, number];
  it(`seeds ${from}-${to}: what is loaded is what the server has`, async () => {
    for (let seed = from; seed <= to; seed += 1) {
      const rand = prng(seed);
      const int = (n: number): number => Math.floor(rand() * n);
      const clock = new Clock();
      const inline = rand() < 0.4;
      let desk = new Desk(makeRows(6 + int(30)), rand() < 0.6, inline);
      const groupBy: readonly GroupField[] = rand() < 0.5 ? ["region"] : ["region", "desk"];
      const grid = open(desk, groupBy, clock, rand() < 0.3 ? 6 : 100);
      let isRunning = true;
      const steps: string[] = [];
      for (let step = 0; step < 60; step += 1) {
        const dice = rand();
        if (dice < 0.35) {
          const row = desk.rows[int(desk.rows.length)]!;
          const kind = rand() < 0.5 ? "cell-update" : "row-update";
          const next = rand() < 0.93 ? { v: step + 1 } : { region: `R${int(4)}` };
          desk.change(row.id, next, kind);
          if (rand() < 0.8) desk.deliver();
          steps.push(`${kind} ${row.id} ${JSON.stringify(next)}`);
        } else if (dice < 0.6 && desk.pending.length > 0) {
          const own = desk.pending[int(desk.pending.length)]!;
          const isOld = rand() < 0.6;
          own.answer(isOld ? own.sent : desk.rows);
          steps.push(`answer ${isOld ? "as sent" : "as now"}`);
        } else if (dice < 0.75) {
          const ids = groupIds(grid);
          const id = ids[int(ids.length)];
          if (id !== undefined) grid.toggleGroup(id);
          steps.push(`toggle ${id}`);
        } else if (dice < 0.79) {
          if (isRunning) grid.refresh({ mode: rand() < 0.5 ? "reset" : "revalidate" });
          steps.push("refresh");
        } else if (dice < 0.83) {
          if (isRunning) grid.stop();
          else grid.start();
          isRunning = !isRunning;
          steps.push(isRunning ? "start" : "stop");
        } else if (dice < 0.85) {
          // Nobody hears the patches of the old server any more.
          desk = new Desk(makeRows(6 + int(30), `s${step}-`), rand() < 0.6, inline);
          grid.setAdapter(desk.adapter());
          steps.push("adapter");
        } else if (dice < 0.89) {
          grid.setViewport({ scrollTop: int(20) * 20 });
          steps.push("scroll");
        } else await clock.run(int(120));
      }
      desk.deliver();
      if (!isRunning) grid.start();
      await desk.answerAll(clock);
      expect(wrong(desk, grid), `seed ${seed}\n${steps.join("\n")}`).toEqual([]);
      // What is kept for groups that are closed, too.
      grid.expandAllGroups();
      for (const top of [0, 400, 800, 0]) {
        grid.setViewport({ scrollTop: top });
        await desk.answerAll(clock);
        expect(wrong(desk, grid), `seed ${seed}, all open\n${steps.join("\n")}`).toEqual([]);
      }
      grid.destroy();
    }
  });
});
