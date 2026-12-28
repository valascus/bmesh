/**
 * Live changes in grouped views (ADR-0003): an independent model of a server, whose
 * answers come in any order and whose patches come late. Once everything has landed the rows with all their
 * values, the group rows, their counts and sums and the counts of the selection are those of the server.
 *
 * `GROUPED_LIVE_SEEDS=1-3000` runs more, `GROUPED_LIVE_TRACE=1` prints the steps of a seed that fails.
 */
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { err, gridError, ok } from "../adapter/errors";
import type { FilterExpr, Query } from "../adapter/query";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { Clock, prng } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { GridApi } from "../grid/grid-api";
import type { RenderRow } from "../grid/render-row";
import { groupKeyId, type GroupRow, type GroupScopePart } from "../grouping/group-rows";
import { scopedSelection } from "../selection/selection-store";
import { totals } from "../totals/totals";
import { deferredLive } from "./deferred-live";
import type { LivePatch, PatchObserver } from "./patch";
import { internalOf } from "../grid/internal-grid-api";

interface Row {
  readonly id: string;
  /** Names that contain one another. */
  readonly side: string;
  readonly sideId: string;
  readonly n: number;
  readonly note: number;
}
type Fields = Record<string, unknown>;
type Path = readonly { readonly field: string; readonly key: unknown }[];

const passes = (row: Row, filter?: FilterExpr<Row>): boolean => {
  if (!filter) return true;
  switch (filter.kind) {
    case "and":
      return filter.children.every((c) => passes(row, c));
    case "or":
      return filter.children.some((c) => passes(row, c));
    case "not":
      return !passes(row, filter.child);
    case "false":
      return false;
    case "id-in":
      return filter.ids.includes(row.id);
    case "predicate": {
      const own = (row as unknown as Fields)[filter.predicate.field];
      if (filter.predicate.op === "eq") return own === filter.predicate.value;
      if (filter.predicate.op === "gt") return Number(own) > Number(filter.predicate.value);
      throw new Error(filter.predicate.op);
    }
  }
};
/** The rows of a query in their order: by its sort, then by id. */
const viewOf = (rows: readonly Row[], q: Pick<Query<Row>, "filter" | "sort">): Row[] =>
  rows
    .filter((r) => passes(r, q.filter))
    .sort((a, b) => {
      for (const { field, direction } of q.sort ?? []) {
        const [x, y] = [a, b].map((r) => (r as unknown as Fields)[field] as number);
        if (x !== y) return (x! < y! ? -1 : 1) * (direction === "desc" ? -1 : 1);
      }
      return Number(a.id.slice(1)) - Number(b.id.slice(1));
    });
const groupsOf = (rows: readonly Row[], fields: readonly string[], path: Path) => {
  const field = fields[path.length]!;
  const own = rows.filter((r) => path.every((p) => (r as unknown as Fields)[p.field] === p.key));
  return [...new Set(own.map((r) => (r as unknown as Fields)[field] as string))]
    .sort()
    .map((key) => {
      const members = own.filter((r) => (r as unknown as Fields)[field] === key);
      const at = [...path, { field, key }];
      return {
        id: `group:${at.map((p) => `${p.field}:${groupKeyId(p.key)}`).join("|")}`,
        field,
        key,
        at,
        members,
        sum: members.reduce((n, r) => n + r.n, 0),
      };
    });
};

interface Pending {
  readonly sent: readonly Row[];
  isOpen: boolean;
  answer(rows: readonly Row[]): void;
  fail(): void;
}
class Host {
  rows: Row[];
  next = 1_000;
  readonly pending: Pending[] = [];
  readonly observers = new Set<PatchObserver<Row>>();
  outbox: LivePatch<Row>[][] = [];
  readonly log: { at: number; reason: FetchReason | undefined; isList: boolean }[] = [];
  constructor(
    count: number,
    readonly clock: Clock,
  ) {
    this.rows = Array.from({ length: count }, (_, i) => ({
      id: `r${i}`,
      side: `S${i % 3}`,
      sideId: `T${i % 2}`,
      n: i,
      note: 0,
    }));
  }
  /** The lists inside groups come by `getGroupChildren`, so any other is the one at the top. */
  tellsLists = true;
  adapter(native: boolean): Adapter<Row> {
    this.tellsLists &&= native;
    const respond = (q: Query<Row>, path: Path, rows: readonly Row[]): GetRowsResponse<Row> => {
      if (q.range.kind !== "offset") throw new Error("offset only");
      const { offset, limit } = q.range;
      const own = viewOf(rows, q);
      const fields = (q.groupBy ?? []).map((g) => String(g.field));
      if (path.length === fields.length) {
        const mine = own.filter((r) =>
          path.every((p) => (r as unknown as Fields)[p.field] === p.key),
        );
        return {
          kind: "flat",
          rows: mine.slice(offset, offset + limit),
          totalCount: mine.length,
        };
      }
      const groups = groupsOf(own, fields, path);
      return {
        kind: "grouped",
        groups: groups.slice(offset, offset + limit).map((g): GroupRow<Row> => ({
          kind: "group",
          id: g.id,
          level: path.length,
          field: g.field as GroupRow<Row>["field"],
          key: g.key,
          path: g.at as unknown as readonly GroupScopePart<Row>[],
          rowCount: g.members.length,
          aggregations: Object.fromEntries((q.aggregations ?? []).map(({ as }) => [as, g.sum])),
        })),
        groupCount: groups.length,
        totalCount: own.length,
      };
    };
    const ask = (
      q: Query<Row>,
      path: Path,
      signal: AbortSignal | undefined,
      reason: FetchReason | undefined,
    ) =>
      new Promise<GetRowsResult<Row>>((resolve) => {
        const isList = path.length === 0 && !!q.groupBy?.length;
        this.log.push({ at: this.clock.t, reason, isList });
        const close = (result: GetRowsResult<Row>): void => {
          if (!own.isOpen) return;
          own.isOpen = false;
          this.pending.splice(this.pending.indexOf(own), 1);
          resolve(result);
        };
        const own: Pending = {
          sent: this.rows,
          isOpen: true,
          answer: (rows) => close(ok(respond(q, path, rows))),
          fail: () => close(err(gridError("network", "down"))),
        };
        this.pending.push(own);
        signal?.addEventListener("abort", () => close(err(gridError("aborted", "aborted"))));
      });
    return {
      capabilities: defaultInMemoryCapabilities("offset"),
      columns: (["side", "sideId", "n", "note"] as const).map((field) => ({
        id: field,
        field,
        type: field === "n" || field === "note" ? ("number" as const) : ("string" as const),
      })),
      getRows: (q, ctx) => ask(q, [], ctx?.signal, ctx?.reason),
      ...(native
        ? {
            getGroupChildren: (r) =>
              ask({ ...r.query, range: r.range }, r.path as Path, r.signal, r.reason),
          }
        : {}),
      subscribe: (o) => {
        this.observers.add(o);
        return () => void this.observers.delete(o);
      },
    };
  }
  change(row: Row, next: Partial<Row>, isRow: boolean, origin?: "save"): void {
    const now = { ...row, ...next };
    this.rows = this.rows.map((r) => (r === row ? now : r));
    const from = origin && { origin };
    this.outbox.push(
      isRow
        ? [{ kind: "row-update", rowId: row.id, row: now, previousRow: row, ...from }]
        : Object.keys(next).map((field) => ({
            kind: "cell-update" as const,
            rowId: row.id,
            field: field as keyof Row,
            value: now[field as keyof Row],
            previousValue: row[field as keyof Row],
            ...from,
          })),
    );
  }
  /** A grid shows no groups: places are not known here, so all is read again. */
  hasFlat = (): boolean => false;
  deliver(): void {
    for (const patches of this.outbox.splice(0))
      for (const o of this.observers) {
        const isSave = patches.some((p) => "origin" in p);
        if (!this.hasFlat() || isSave) o.onPatches?.(patches);
        if (this.hasFlat()) o.onInvalidate?.();
      }
  }
}

const describeRow = (grid: GridApi<Row>, row: RenderRow<Row>): string => {
  if (row.kind === "group") {
    const { rowCount, aggregations } = row.group;
    return `${row.rowId} ${rowCount} ${JSON.stringify(aggregations)}${row.expanded ? " open" : ""}`;
  }
  // What the cells show: a patch changes the row without a new snapshot.
  return row.kind === "data" ? JSON.stringify(grid.getRow(row.rowId)) : `${row.kind} ${row.rowId}`;
};
/** The display rows of the server for the state of the grid. */
const truth = (host: Host, grid: GridApi<Row>): string[] => {
  const state = grid.getState();
  const filter = grid.getEffectiveFilter();
  const rows = viewOf(host.rows, { ...(filter ? { filter } : {}), sort: state.sort ?? [] });
  const fields = (state.groupBy ?? []).map((g) => String(g.field));
  const sums = (state.aggregations ?? []).length > 0;
  const walk = (path: Path): string[] => {
    if (path.length === fields.length) {
      return rows
        .filter((r) => path.every((p) => (r as unknown as Fields)[p.field] === p.key))
        .map((r) => JSON.stringify(r));
    }
    return groupsOf(rows, fields, path).flatMap((g) => {
      const isOpen = state.expandedGroups.includes(g.id);
      const own = `${g.id} ${g.members.length} ${JSON.stringify({ ...(sums && { total: g.sum }), ...(process.env["GROUPED_LIVE_TOTALS"] && { n: g.sum }) })}`;
      return isOpen ? [`${own} open`, ...walk(g.at)] : [own];
    });
  };
  return walk([]);
};
const ROW = 20;
const isAll = (grid: GridApi<Row>): boolean => {
  const { selection } = grid.getSnapshot();
  return selection.base === "all" && selection.exclude.size === 0;
};
const wrong = (host: Host, grid: GridApi<Row>): string[] => {
  const want = truth(host, grid);
  const { rows, rowsStartIndex, queryState } = grid.getSnapshot();
  const out = queryState.kind === "success" ? [] : [`state ${queryState.kind}`];
  rows.forEach((row, i) => {
    const [own, its] = [describeRow(grid, row), want[rowsStartIndex + i]];
    if (own !== its) out.push(`at ${rowsStartIndex + i}: ${own}, the server has ${its}`);
  });
  if (rows.length === 0 && want.length > 0) out.push("nothing on screen");
  const size = internalOf(grid)._displayRows().size();
  if (size !== want.length) out.push(`${size} rows, the server has ${want.length}`);
  const count = grid.getSelectionCount();
  if (isAll(grid) && count.precision === "exact") {
    const filter = grid.getEffectiveFilter();
    const all = viewOf(host.rows, filter ? { filter } : {}).length;
    if (count.value !== all) out.push(`${count.value} selected, the server has ${all}`);
  }
  return out;
};

const mount = (host: Host, clock: Clock, rand: () => number, groupBy: readonly string[]) =>
  createGrid<Row>({
    ...(process.env["GROUPED_LIVE_DEFER"] ? { live: deferredLive({ mode: "apply" }) } : {}),
    ...(process.env["GROUPED_LIVE_TOTALS"] ? { totals: totals({ columns: ["n"] }) } : {}),
    adapter: host.adapter(rand() < 0.6),
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    overscanRows: 2,
    filterDebounceMs: 0,
    initialViewport: { containerHeight: ROW * (rand() < 0.5 ? 8 : 60), rowHeight: ROW },
    selection: scopedSelection(),
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      groupBy: groupBy.map((field) => ({ field })),
      ...(rand() < 0.5 ? { aggregations: [{ function: "sum", field: "n", as: "total" }] } : {}),
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    } as never,
    blockCache: { blockSize: 4, maxBlocks: rand() < 0.3 ? 8 : 100 },
  });

/** Two changes of a row that is not loaded, in one frame: T-LV-98 has them; here they are left out. */
const isKnown = (host: Host, id: string): boolean =>
  host.outbox.some((patches) => patches.some((p) => "rowId" in p && p.rowId === id));

const play = async (seed: number): Promise<string[]> => {
  const rand = prng(seed);
  const int = (n: number): number => Math.floor(rand() * n);
  const clock = new Clock();
  const host = new Host(6 + int(40), clock);
  const groupings = [["side"], ["side", "sideId"], ["sideId", "side"]] as const;
  const grids = Array.from({ length: rand() < 0.25 ? 2 : 1 }, () =>
    mount(host, clock, rand, groupings[int(3)]!),
  );
  host.hasFlat = () => grids.some((grid) => !grid.getState().groupBy?.length);
  const steps: string[] = [];
  let failed = false;
  /** Rows with a change in this frame. */
  let touched = new Set<string>();
  // A third of the runs has nothing in it that may read sooner.
  const calm = rand() < 0.35;
  for (let i = 0; i < 70; i += 1) {
    const grid = grids[int(grids.length)]!;
    const dice = rand();
    const pick = host.rows[int(host.rows.length)];
    const does = (what: string, act: () => unknown): void => {
      steps.push(`${clock.t} ${what}`);
      act();
    };
    if (dice < 0.36 && pick) {
      if (touched.has(pick.id) || isKnown(host, pick.id)) continue;
      touched.add(pick.id);
      const kinds: Partial<Row>[] = [
        { note: i + 1 },
        { note: i + 1 },
        { note: -i },
        { n: int(100) },
        { side: `S${int(4)}` },
        { sideId: `T${int(3)}`, note: i },
      ];
      const next = kinds[int(kinds.length)]!;
      const isRow = rand() < 0.5;
      const save = !calm && rand() < 0.15 ? ("save" as const) : undefined;
      does(`${save ?? "live"} ${isRow ? "row" : "cell"} ${pick.id} ${JSON.stringify(next)}`, () =>
        host.change(pick, next, isRow, save),
      );
      if (rand() < 0.8) host.deliver();
    } else if (dice < 0.4) {
      does("insert", () => {
        const row: Row = {
          id: `r${(host.next += 1)}`,
          side: `S${int(4)}`,
          sideId: "T0",
          n: 1,
          note: 0,
        };
        host.rows = [...host.rows, row];
        host.outbox.push([{ kind: "row-insert", rowId: row.id, row, index: host.rows.length - 1 }]);
        host.deliver();
      });
    } else if (dice < 0.43 && host.rows.length > 3 && pick) {
      if (isKnown(host, pick.id)) continue;
      does(`delete ${pick.id}`, () => {
        const index = host.rows.indexOf(pick);
        host.rows = host.rows.filter((r) => r !== pick);
        host.outbox.push([{ kind: "row-delete", rowId: pick.id, row: pick, index }]);
        host.deliver();
      });
    } else if (dice < 0.63 && host.pending.length > 0) {
      const own = host.pending[int(host.pending.length)]!;
      const how = rand();
      if (how < 0.06) {
        failed = true;
        does("fail", () => own.fail());
      } else
        does(how < 0.55 ? "answer as sent" : "answer as now", () =>
          own.answer(how < 0.55 ? own.sent : host.rows),
        );
    } else if (dice < 0.73) {
      const ids = grid.getSnapshot().rows.flatMap((r) => (r.kind === "group" ? [r.rowId] : []));
      const id = ids[int(ids.length)];
      if (id) does(`toggle ${id}`, () => grid.toggleGroup(id));
    } else if (dice < 0.77) {
      does("scroll", () => grid.setViewport({ scrollTop: int(20) * ROW }));
    } else if (dice < 0.79) {
      does("select all", () => grid.selectAllMatching());
    } else if (process.env["GROUPED_LIVE_DEFER"] && dice >= 0.93) {
      const mode = rand() < 0.5 ? "defer" : "apply";
      if (dice < 0.97) does(mode, () => grid.setLiveMode(mode));
      else does("apply pending", () => void grid.applyPending());
    } else if (calm || dice >= 0.89) {
      // Time only.
    } else if (dice < 0.81) {
      does("refresh", () => grid.refresh({ mode: rand() < 0.5 ? "reset" : "revalidate" }));
    } else if (dice < 0.83) {
      does("stop, start", () => {
        grid.stop();
        if (rand() < 0.5) host.deliver();
        grid.start();
      });
    } else if (dice < 0.85) {
      const sort = [[], [{ field: "n", direction: "asc" }], [{ field: "note", direction: "desc" }]];
      const next = sort[int(3)]!;
      does(`sort ${JSON.stringify(next)}`, () => grid.setSort(next as never));
    } else if (dice < 0.87) {
      const next =
        rand() < 0.5 ? undefined : { field: rand() < 0.5 ? "n" : "note", op: "gt", value: 5 };
      does(`filter ${JSON.stringify(next)}`, () =>
        grid.setFilter(next && ({ kind: "predicate", predicate: next } as never)),
      );
    } else if (dice < 0.88) {
      const next = rand() < 0.4 ? [] : groupings[int(3)]!;
      does(`group ${next.join()}`, () =>
        grid.setGroupBy(next.map((field) => ({ field })) as never),
      );
    } else {
      does("another adapter", () => grid.setAdapter(host.adapter(rand() < 0.5)));
    }
    if (rand() < 0.75) {
      await clock.run(int(4) === 0 ? 300 : 16 + int(60));
      touched = new Set();
    } else await Clock.drain();
  }
  host.deliver();
  await clock.run(20);
  const settle = async (): Promise<void> => {
    for (let quiet = 0, i = 0; quiet < 15; i += 1) {
      if (i > 300) throw new Error("It never rests.");
      await clock.run(100);
      quiet = host.pending.length === 0 ? quiet + 1 : 0;
      while (host.pending.length > 0) host.pending[int(host.pending.length)]!.answer(host.rows);
    }
  };
  await settle();
  if (process.env["GROUPED_LIVE_DEFER"]) {
    for (const grid of grids) {
      grid.setLiveMode("apply");
      void grid.applyPending();
    }
    await settle();
  }
  if (failed) {
    // A failed read is not repeated by itself; the next change that is named has all of it read again.
    const row = host.rows[0]!;
    host.change(row, { side: row.side === "S1" ? "S2" : "S1", n: 7, note: 777 }, false);
    host.deliver();
    await settle();
  }
  const out = grids.flatMap((grid, g) => wrong(host, grid).map((w) => `grid ${g}: ${w}`));
  if (calm && !failed) {
    // The rate, for one grid: a list that is read for a live change comes a second after the last one.
    const lists = host.log.filter(
      ({ reason, isList }) =>
        isList && reason?.kind === "invalidate" && reason.source === "grouped-row-move",
    );
    if (grids.length === 1 && host.tellsLists) {
      const starts = [...new Set(lists.map(({ at }) => at))];
      starts.forEach((at, i) => {
        if (i > 0 && at - starts[i - 1]! < 1_000) out.push(`read after ${at - starts[i - 1]!} ms`);
      });
    }
  }
  for (const grid of grids) grid.destroy();
  if (out.length > 0 && process.env["GROUPED_LIVE_TRACE"]) {
    const asked = host.log.map(
      (l) => `${l.at} ask ${l.isList ? "list" : "rows"} ${JSON.stringify(l.reason)}`,
    );
    const at = (line: string): number => Number(line.split(" ")[0]);
    console.log([...steps, ...asked].sort((a, b) => at(a) - at(b)).join("\n"));
  }
  return out;
};

describe("T-LV-104 whatever comes in which order, the grid ends with what the server has", () => {
  const [from, to] = (process.env["GROUPED_LIVE_SEEDS"] ?? "1-150").split("-").map(Number) as [
    number,
    number,
  ];
  it(`seeds ${from}-${to}`, async () => {
    const bad: Record<number, string[]> = {};
    for (let seed = from; seed <= to; seed += 1) {
      const out = await play(seed);
      if (out.length > 0) bad[seed] = out.slice(0, 3);
    }
    expect(Object.keys(bad).length, JSON.stringify(Object.entries(bad).slice(0, 6), null, 1)).toBe(
      0,
    );
  }, 540_000);
});
