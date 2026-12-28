/**
 * Soak: a grid driven at random against a small server written for this file. Nothing is
 * shared with the harnesses of the author: own clock, own server, own oracle (the display list is
 * derived from the server's rows and the public grid state).
 */
import type { Adapter, GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import { defaultInMemoryCapabilities, type AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, Query, Range } from "../adapter/query";
import type { SelectionFilter } from "../adapter/selection-filter";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import type { GridState } from "../grid/grid-state";
import { getChildRowId } from "../grid/render-row";
import type { Scheduler } from "../grid/scheduler";
import { decodePathKey, encodePathKey } from "../group-tree/path-key";
import { childRows } from "../rows/child-rows";
import { deferredLive } from "../live/deferred-live";
import { groupKeyId, type GroupRow, type GroupScopePart } from "../grouping/group-rows";
import type { LivePatch, PatchObserver } from "../live/patch";
import { toggleGroupSelection } from "../selection/group-selection";
import { materialiseSelection } from "../selection/materialise";
import { Sel, type SelectionPolicy } from "../selection/sel";
import { selectRange } from "../selection/range-resolver";
import { itemsOf } from "./short-page";
import { exportedRows, outputProblems } from "../selection/selection-outputs.harness";
import { malformed, SelectionOracle, type SavedModel } from "../selection/selection-oracle.harness";
import { scopedSelection } from "../selection/selection-store";
import { getSelectionSummary } from "../selection/selection-summary";
import { createRequestScheduler, type RequestScheduler } from "./request-scheduler";
import { internalOf } from "../grid/internal-grid-api";

export interface Item {
  id: string;
  region: string;
  account: string;
  /** The third group level; some rows have none. */
  desk: string | null;
  n: number;
  v: number;
  /** Server order; never changes. */
  pos: number;
  /** Views with child rows: how many lines the row has, and what they say. */
  childCount?: number;
  lineValue?: number;
}

export type Rand = () => number;
export const prng = (seed: number): Rand => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// ─── Clock ────────────────────────────────────────────────────────────────────
export class Clock implements Scheduler {
  t = 0;
  private seq = 0;
  private tasks: { at: number; seq: number; run: () => void }[] = [];
  private add(ms: number, run: () => void): () => void {
    const task = { at: this.t + ms, seq: (this.seq += 1), run };
    this.tasks.push(task);
    return () => {
      const i = this.tasks.indexOf(task);
      if (i >= 0) this.tasks.splice(i, 1);
    };
  }
  scheduleFrame = (run: () => void): (() => void) => this.add(16 - (this.t % 16) || 16, run);
  scheduleAfter = (ms: number, run: () => void): (() => void) => this.add(Math.max(0, ms), run);
  now = (): number => this.t;
  static drain = (): Promise<void> => new Promise((r) => setImmediate(r));
  async run(ms: number, each?: () => void): Promise<void> {
    const end = this.t + ms;
    await Clock.drain();
    for (;;) {
      let next: (typeof this.tasks)[number] | undefined;
      for (const task of this.tasks) {
        if (task.at > end) continue;
        if (!next || task.at < next.at || (task.at === next.at && task.seq < next.seq)) next = task;
      }
      if (!next) break;
      this.tasks.splice(this.tasks.indexOf(next), 1);
      this.t = Math.max(this.t, next.at);
      next.run();
      await Clock.drain();
      each?.();
    }
    this.t = end;
  }
}

// ─── Server ───────────────────────────────────────────────────────────────────
const matches = (row: Item, filter: FilterExpr<Item> | undefined): boolean => {
  if (!filter) return true;
  if (filter.kind === "and") return filter.children.every((c) => matches(row, c));
  if (filter.kind === "or") return filter.children.some((c) => matches(row, c));
  if (filter.kind === "not") return !matches(row, filter.child);
  if (filter.kind === "predicate") {
    const { field, op, value } = filter.predicate;
    const own = row[field as keyof Item];
    if (op === "eq") return own === value;
    if (op === "gte") return (own as number) >= (value as number);
    if (op === "lt") return (own as number) < (value as number);
    throw new Error(`op ${op}`);
  }
  if (filter.kind === "false") return false;
  if (filter.kind === "id-in") return filter.ids.includes(row.id);
  throw new Error(`filter ${String((filter as { kind: string }).kind)}`);
};
const order =
  (sort: Query<Item>["sort"]) =>
  (a: Item, b: Item): number => {
    for (const { field, direction } of sort ?? []) {
      const x = a[field as keyof Item];
      const y = b[field as keyof Item];
      if (x == null || y == null) throw new Error(`sort by ${field}`);
      if (x !== y) return (x < y ? -1 : 1) * (direction === "desc" ? -1 : 1);
    }
    return a.pos - b.pos;
  };

/** Groups in key order, the rows without a key last. */
const keyRank = (key: string | null): string => (key === null ? "~" : key);

export class Server {
  rows: Item[] = [];
  observers = new Set<PatchObserver<Item>>();
  /** The parents the user expanded: the grid has to show exactly their lines. */
  readonly opened = new Set<string>();
  /** Requests for the lines of a parent that was collapsed. */
  readonly strays: string[] = [];
  /** Ids of lines are those of data rows, or of other parents' lines. */
  clash = false;
  /** Answers rows to every query, grouped or not. */
  ignoresGroupBy = false;
  constructor(
    readonly rand: Rand,
    /** Some rows have lines. */
    readonly lines = false,
    /** Ids are not used twice: a saved selection never names a row of the next server. */
    public nextId = 0,
  ) {}
  linesOf(row: Item): Item[] {
    return Array.from({ length: row.childCount ?? 0 }, (_, i) => ({
      ...row,
      id: !this.clash || i % 3 === 2 ? `${row.id}/${i + 1}` : i % 3 === 0 ? `r${i + 1}` : `x${i}`,
      v: (row.lineValue ?? 0) * 10 + i,
      childCount: 0,
    }));
  }
  seed(count: number, regions: number, accounts: number): void {
    for (let i = 0; i < count; i += 1) this.rows.push(this.make(i, regions, accounts));
  }
  make(pos: number, regions: number, accounts: number): Item {
    const p = (k: number): string => String(k).padStart(4, "0");
    // Uneven groups: low numbers are large.
    const skew = (n: number): number => Math.floor(this.rand() ** 2 * n);
    return {
      id: `r${(this.nextId += 1)}`,
      region: `R${p(skew(regions))}`,
      account: `A${p(skew(accounts))}`,
      desk: this.nextId % 10 < 3 ? null : `D${this.nextId % 4}`,
      n: Math.floor(this.rand() * 100),
      v: 0,
      pos,
      ...(this.lines
        ? { childCount: this.nextId % 3 === 0 ? 1 + (this.nextId % 5) : 0, lineValue: 0 }
        : {}),
    };
  }
  view(q: Pick<Query<Item>, "filter" | "sort">): Item[] {
    return this.rows.filter((r) => matches(r, q.filter)).sort(order(q.sort));
  }
  /** `desc`: per level, as in the group clauses. */
  groups(
    rows: readonly Item[],
    groupBy: readonly string[],
    path: readonly GroupScopePart<Item>[],
    desc: readonly boolean[] = [],
  ) {
    const field = groupBy[path.length] as "region" | "account" | "desk";
    const by = new Map<string | null, Item[]>();
    for (const r of rows) {
      const list = by.get(r[field]);
      if (list) list.push(r);
      else by.set(r[field], [r]);
    }
    return [...by.entries()]
      .sort(([a], [b]) => (keyRank(a) < keyRank(b) === !desc[path.length] ? -1 : 1))
      .map(([key, members]) => ({ key, members, field, path: [...path, { field, key }] }));
  }
  /** Hears what is pushed, before the grid does. */
  heard: ((patches: readonly LivePatch<Item>[]) => void) | undefined;
  emit(patches: readonly LivePatch<Item>[]): void {
    this.heard?.(patches);
    for (const o of this.observers) o.onPatches?.(patches);
  }
}

export interface Config {
  pagination: "offset" | "cursor";
  groupBy: readonly string[];
  count: "exact" | "approximate" | "none";
  native: boolean;
  /** The place of a row is a column too, so that the grid can sort by it. */
  sortsByPlace?: boolean;
  inline: boolean;
  shared: boolean;
  /** Undeclared page cap. */
  cap?: number | undefined;
  /** Declared page cap (`capabilities.maxPageSize`). */
  maxPage?: number | undefined;
  blockSize: number;
  maxBlocks: number;
  rows: number;
  regions: number;
  accounts: number;
  /** The server mutates while answers are on the way. */
  faults: boolean;
  /** Detail rows, as tall as data rows. */
  detail?: boolean;
  /** Child rows, as tall as data rows. */
  lines?: boolean;
  /** Patches that arrive late, row moves, focus, and stops that nobody makes up for. */
  extended?: boolean;
  /** Inserts, deletes and moves whose effect an earlier answer already contained. */
  counted?: boolean;
  /** With `deferred`: the server announces every change. */
  told?: boolean;
  /**
   * Live changes wait (`live: deferredLive()`): while they do, the rows on screen stay as they are,
   * and after `applyPending` or a refresh the grid equals the server.
   */
  /** At rest a value that the query does not name comes, which may cost no request. */
  counting?: boolean | undefined;
  /** Deferred: the steps that came later, so that older seeds keep theirs. */
  readonly more?: boolean;
  deferred?: boolean;
  /**
   * What apps and servers do against the rules: ids of lines that are those of rows or of other
   * lines, a `groupBy` that is refused or ignored. And the oracles that the third review of P4 asked
   * for: a sort leaves the scroll position, a failed refresh leaves the lines.
   */
  odd?: boolean;
  /** Another query starts at its top (the default of the grid); without it the scroll position stays. */
  top?: boolean;
  initial?: CreateGridOptions<Item>["initialState"];
  /** Rows are selected under this policy, and compared with a model of the gestures. */
  select?: Partial<SelectionPolicy>;
  /** The server counts and sums a selection (`countSelection`, `summariseSelection`). */
  counts?: boolean;
  /** The server does not count the rows of its groups (E-67). */
  uncounted?: boolean;
  /** An approximate count is this many times the real one (1.1): below 1 it is too low. */
  estimate?: number;
}

export interface Req {
  readonly at: number;
  readonly path: string;
  readonly range: Range;
  readonly reason: FetchReason | undefined;
  readonly query: Query<Item>;
  open: boolean;
  aborted: boolean;
  /** When its rows came; not for one that failed. */
  answeredAt?: number;
}

/** An insert, a delete or a move that was pushed. */
export interface Shift {
  readonly at: number;
  readonly counts: boolean;
}
/** Its first answer brings the count of a view. A refresh that keeps the rows keeps the count as well. */
const begins = ({ reason }: Req): boolean =>
  reason?.kind === "refresh"
    ? reason.mode === "reset"
    : ["initial", "query-changed", "adapter-swap"].includes(reason?.kind ?? "");
/**
 * T-BC-50: `last` reads the count of a flat list, once, because its first answer and a change crossed:
 * nobody could tell whether the count had the change. It comes a second after the last insert or delete,
 * and only when nothing that was asked for after the last change has been answered.
 */
export const isCountRead = (last: Req, log: readonly Req[], shifts: readonly Shift[]): boolean => {
  const { kind, source, detail } = { source: "", detail: undefined, ...last.reason! };
  if (kind !== "invalidate" || source !== "row" || detail !== undefined) return false;
  const viewOf = ({ query: { range: _, ...query } }: Req): string => JSON.stringify(query);
  const own = log.filter((req) => req !== last && viewOf(req) === viewOf(last));
  const start = own.map(begins).lastIndexOf(true);
  const first = own
    .slice(Math.max(0, start))
    .filter(({ answeredAt, aborted }) => answeredAt !== undefined && !aborted)
    .sort((a, b) => a.answeredAt! - b.answeredAt!)[0];
  const changed = shifts.filter(({ counts }) => counts).at(-1)?.at ?? Infinity;
  return (
    first !== undefined &&
    shifts.some(({ at }) => at >= first.at && at <= first.answeredAt!) &&
    last.at >= changed + 1_000 &&
    !own.some(({ at, answeredAt }) => at > shifts.at(-1)!.at && answeredAt !== undefined)
  );
};

/** Ids without quotes, for happy-dom's selectors. Not for scoped requests: the grid builds those ids. */
export const idStyle = { plain: false };
const idOfPath = (path: readonly GroupScopePart<Item>[]): string =>
  idStyle.plain
    ? `g-${path.map((p) => String(p.key)).join("-")}`
    : `group:${path.map((p) => `${String(p.field)}:${groupKeyId(p.key)}`).join("|")}`;

export interface Net {
  delay(): number;
  fate(): "ok" | "error" | "reject" | "short";
  lateRead(): boolean;
  honoursAbort(): boolean;
}

export const adapterOn = (
  server: Server,
  config: Config,
  clock: Clock,
  net: Net,
  log: Req[],
): Adapter<Item> => {
  const capabilities: AdapterCapabilities = {
    ...defaultInMemoryCapabilities(config.pagination),
    totalCount: config.count,
    pageSize: config.blockSize,
    ...(config.select ? { exportSelectionFilter: true } : {}),
    ...(config.maxPage !== undefined ? { maxPageSize: config.maxPage } : {}),
  };
  const respond = (
    q: Query<Item>,
    path: readonly GroupScopePart<Item>[],
    range: Range,
    short: boolean,
  ): GetRowsResponse<Item> => {
    const groupBy = server.ignoresGroupBy ? [] : (q.groupBy ?? []).map((g) => String(g.field));
    const desc = (q.groupBy ?? []).map((g) => g.direction === "desc");
    const all = server.view(q).filter((r) => path.every((p) => r[p.field as keyof Item] === p.key));
    const page = <T>(
      items: readonly T[],
      keyOf: (item: T) => string,
      after: (c: string) => number,
    ) => {
      const start =
        range.kind === "offset"
          ? range.offset
          : range.cursor === undefined
            ? 0
            : after(range.cursor);
      let limit = Math.min(range.limit, config.cap ?? Infinity);
      if (short) limit = Math.max(1, Math.floor(limit * server.rand()));
      const slice = items.slice(start, start + limit);
      const more = start + limit < items.length && slice.length > 0;
      return {
        slice,
        cursor:
          range.kind === "cursor" && more ? { nextCursor: keyOf(slice.at(-1)!) } : ({} as object),
      };
    };
    const counted = (n: number): number | undefined =>
      config.count === "exact"
        ? n
        : config.count === "none"
          ? undefined
          : Math.ceil(n * (config.estimate ?? 1.1));
    if (path.length < groupBy.length) {
      const list = server.groups(all, groupBy, path, desc);
      const { slice, cursor } = page(
        list,
        (g) => keyRank(g.key),
        (c) => {
          const i = list.findIndex((g) =>
            desc[path.length] ? keyRank(g.key) < c : keyRank(g.key) > c,
          );
          return i < 0 ? list.length : i;
        },
      );
      const total = counted(all.length);
      const groupCount = counted(list.length);
      const rowOf = (g: (typeof list)[number], inline: boolean): GroupRow<Item> => {
        const leaf = g.path.length === groupBy.length;
        const subs = leaf ? [] : server.groups(g.members, groupBy, g.path, desc);
        return {
          kind: "group",
          id: idOfPath(g.path),
          level: g.path.length - 1,
          field: g.field,
          key: g.key,
          path: g.path,
          rowCount: config.uncounted ? (undefined as never) : g.members.length,
          ...(leaf ? {} : { childCount: subs.length }),
          aggregations: {},
          ...(inline
            ? {
                children: leaf
                  ? { kind: "rows" as const, rows: g.members }
                  : { kind: "groups" as const, groups: subs.map((s) => rowOf(s, true)) },
              }
            : {}),
        };
      };
      return {
        kind: "grouped",
        groups: slice.map((g) => rowOf(g, config.inline)),
        ...(total !== undefined ? { totalCount: total } : {}),
        ...(groupCount !== undefined ? { groupCount } : {}),
        ...cursor,
      };
    }
    const cmp = order(q.sort);
    const { slice, cursor } = page(
      all,
      (r) => JSON.stringify(r),
      (c) => {
        if (!c.startsWith("{")) return 0; // it is of a list of groups (`ignoresGroupBy`)
        const last = JSON.parse(c) as Item;
        const i = all.findIndex((r) => cmp(r, last) > 0);
        return i < 0 ? all.length : i;
      },
    );
    const total = counted(all.length);
    return {
      kind: "flat",
      rows: slice.map((r) => ({ ...r })),
      ...(total !== undefined ? { totalCount: total } : {}),
      ...cursor,
    };
  };
  const ask = <T>(
    query: Query<Item>,
    path: string,
    range: Range,
    signal: AbortSignal | undefined,
    reason: FetchReason | undefined,
    read: (short: boolean) => T,
  ): Promise<AdapterResult<T>> =>
    new Promise((resolve, reject) => {
      const req: Req = {
        at: clock.t,
        path,
        range,
        reason,
        query,
        open: true,
        aborted: false,
      };
      log.push(req);
      const fate = net.fate();
      const early = net.lateRead() ? undefined : read(fate === "short");
      const cancel = clock.scheduleAfter(net.delay(), () => {
        req.open = false;
        if (fate === "error") resolve(err(gridError("network", "HTTP 500")));
        else if (fate === "reject") reject(new Error("socket hang up"));
        else {
          req.answeredAt = clock.t;
          resolve(ok(early ?? read(fate === "short")));
        }
      });
      const honours = net.honoursAbort();
      signal?.addEventListener(
        "abort",
        () => {
          req.aborted = true;
          if (!honours || !req.open) return;
          req.open = false;
          cancel();
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
    });
  const send = (
    query: Query<Item>,
    path: readonly GroupScopePart<Item>[],
    range: Range,
    signal: AbortSignal | undefined,
    reason: FetchReason | undefined,
  ): Promise<GetRowsResult<Item>> =>
    ask(query, path.map((p) => String(p.key)).join("/"), range, signal, reason, (short) =>
      respond(query, path, range, short),
    );
  const selected = (filter: SelectionFilter<Item>): Item[] =>
    filter.kind === "false" ? [] : server.view({ filter: filter.expr });
  /** A question about a selection: read when it is asked or when it arrives, and it may fail. */
  const service = <T>(signal: AbortSignal, read: () => T): Promise<AdapterResult<T>> =>
    new Promise((resolve) => {
      const fate = net.fate();
      const early = net.lateRead() ? undefined : ok(read());
      const cancel = clock.scheduleAfter(net.delay(), () =>
        resolve(
          fate === "ok" || fate === "short"
            ? (early ?? ok(read()))
            : err(gridError("network", "HTTP 500")),
        ),
      );
      if (!net.honoursAbort()) return;
      signal.addEventListener("abort", () => {
        cancel();
        resolve(err(gridError("aborted", "aborted")));
      });
    });
  return {
    capabilities,
    columns: [
      { id: "region", field: "region", type: "string" },
      { id: "account", field: "account", type: "string" },
      ...(config.extended || config.groupBy.includes("desk")
        ? [{ id: "desk", field: "desk" as const, type: "string" as const }]
        : []),
      { id: "n", field: "n", type: "number" },
      { id: "v", field: "v", type: "number" },
      ...(config.sortsByPlace
        ? [{ id: "pos", field: "pos" as const, type: "number" as const }]
        : []),
    ],
    getRows: (q, ctx) => send(q, [], q.range, ctx?.signal, ctx?.reason),
    ...(config.native
      ? {
          getGroupChildren: (r) => send(r.query, r.path, r.range, r.signal, r.reason),
        }
      : {}),
    ...(config.select
      ? {
          exportRows: async (request) =>
            ok(
              exportedRows(server, request)
                .map((r) => r.id)
                .join(),
            ),
        }
      : {}),
    ...(config.counts
      ? {
          getRowIds: ({ query, range, signal }) =>
            ask(query, "ids", range, signal, { kind: "aux", op: "resolve-range" }, (short) =>
              itemsOf(respond({ ...query, groupBy: [] }, [], range, short)).map(
                (row) => (row as Item).id,
              ),
            ),
          countSelection: ({ filter, signal }) => service(signal, () => selected(filter).length),
          summariseSelection: ({ filter, signal }) =>
            service(signal, () => {
              const rows = selected(filter);
              const value = rows.reduce((sum, row) => sum + row.v, 0);
              return {
                count: rows.length,
                precision: "exact" as const,
                hiddenCount: undefined,
                byDimension:
                  rows.length > 0 ? [{ dimension: null, value, count: rows.length }] : [],
                source: "adapter" as const,
              };
            }),
          matches: ({ query, ids, signal }) =>
            service(
              signal,
              () => new Set(server.view(query).flatMap((r) => (ids.includes(r.id) ? [r.id] : []))),
            ),
        }
      : {}),
    ...(config.lines
      ? {
          getChildren: (id: string, { signal }: { readonly signal: AbortSignal }) => {
            const range: Range = { kind: "offset", offset: 0, limit: 1 };
            const reason: FetchReason = { kind: "row-children", parentId: id };
            if (!server.opened.has(id)) server.strays.push(id);
            return ask({ range }, `children:${id}`, range, signal, reason, () =>
              server.rows.filter((r) => r.id === id).flatMap((r) => server.linesOf(r)),
            );
          },
        }
      : {}),
    subscribe: (observer) => {
      server.observers.add(observer);
      return () => server.observers.delete(observer);
    },
  };
};

// ─── Oracle ───────────────────────────────────────────────────────────────────
export interface Want {
  id: string;
  kind: "group" | "data" | "detail" | "line";
  row?: Item;
  rowCount?: number;
  expanded?: boolean;
  pos: number;
  size: number;
}
export const truth = (server: Server, grid: GridApi<Item>): Want[] => {
  const state = grid.getState();
  const groupBy = (state.groupBy ?? []).map((g) => String(g.field));
  const desc = (state.groupBy ?? []).map((g) => g.direction === "desc");
  const rows = server.view({
    ...(grid.getEffectiveFilter() ? { filter: grid.getEffectiveFilter()! } : {}),
    sort: state.sort ?? [],
  });
  const open = new Set(state.expandedGroups);
  const closed = new Set(state.collapsedGroups ?? []);
  const defaults = state.expansionDefaults ?? ["collapsed"];
  const details = new Set(state.expandedDetail);
  const out: Want[] = [];
  const walk = (members: readonly Item[], path: readonly GroupScopePart<Item>[]): void => {
    if (path.length === groupBy.length) {
      members.forEach((row, i) => {
        out.push({ id: row.id, kind: "data", row, pos: i + 1, size: members.length });
        if (details.has(row.id))
          out.push({ id: `detail:${row.id}`, kind: "detail", pos: 0, size: 0 });
        if (!server.opened.has(row.id)) return;
        server.linesOf(row).forEach((line, n, lines) => {
          const id = getChildRowId(row.id, line.id);
          out.push({ id, kind: "line", row: line, pos: n + 1, size: lines.length });
        });
      });
      return;
    }
    const list = server.groups(members, groupBy, path, desc);
    list.forEach((g, i) => {
      const id = idOfPath(g.path);
      const byDefault = defaults[Math.min(path.length, defaults.length - 1)] === "expanded";
      const expanded = byDefault ? !closed.has(id) : open.has(id);
      out.push({
        id,
        kind: "group",
        rowCount: g.members.length,
        expanded,
        pos: i + 1,
        size: list.length,
      });
      if (expanded) walk(g.members, g.path);
    });
  };
  walk(rows, []);
  return out;
};

export const ROW = 32;
export const VISIBLE = 12;

/** The problems of a grid at rest, against the server's truth. */
export const problems = (
  server: Server,
  grid: GridApi<Item>,
  config: Config,
  /** Blocks outside the window may be out of date (E-25), and the size with them. */
  loose = false,
): string[] => {
  // The size counts only the detail rows of loaded parents.
  if ((grid.getState().expandedDetail ?? []).length > 0) loose = true;
  // A group without a count takes its size from the blocks that landed.
  if (config.uncounted && (grid.getState().groupBy ?? []).length > 0) loose = true;
  const out: string[] = [];
  const want = truth(server, grid);
  // And the lines of loaded parents: one that was never on display has not been asked for them.
  if (server.opened.size > 0) {
    const flat = (grid.getState().groupBy ?? []).length === 0;
    if (!loose && flat && config.count === "exact" && config.pagination === "offset") {
      // A loaded parent that still has lines: those it was given, with an error row below them when
      // reading them again failed off display; or the one status row.
      const under = grid
        .getLoadedRowIds()
        .filter((id) => server.opened.has(id) && (grid.getRow(id)!.childCount ?? 0) > 0)
        .map((id) => grid.getChildRowsState(id))
        .reduce((n, l) => n + ((l?.count ?? 0) + (l?.status === "error" ? 1 : 0) || 1), 0);
      const rows = want.filter((w) => w.kind === "data").length;
      const shown = internalOf(grid)._displayRows().size();
      if (shown !== rows + under) out.push(`size ${shown}, ${rows} rows and ${under} lines`);
    }
    loose = true;
  }
  const snap = grid.getSnapshot();
  const { rows, rowsStartIndex } = snap;
  const flatCursor =
    config.pagination === "cursor" &&
    !snap.rows.some((r) => r.kind === "group") &&
    (grid.getState().groupBy ?? []).length === 0;
  if (snap.queryState.kind !== "success") out.push(`queryState ${snap.queryState.kind}`);
  if (want.length === 0) {
    if (rows.length > 0) out.push(`rows ${rows.length} but the server has none`);
    return out;
  }
  if (rows.length === 0) return [...out, `blank window, server has ${want.length} display rows`];
  const size = internalOf(grid)._displayRows().size();
  const top = snap.viewport.scrollTop;
  const first = Math.min(size - 1, Math.floor(top / ROW));
  const last = Math.min(size - 1, Math.ceil((top + ROW * VISIBLE) / ROW) - 1);
  if (rowsStartIndex > first || rowsStartIndex + rows.length - 1 < last)
    out.push(`window ${rowsStartIndex}+${rows.length} misses visible ${first}..${last} of ${size}`);
  const exact = internalOf(grid)._groupedRowCount() >= 0 && config.count === "exact";
  const grouped = (grid.getState().groupBy ?? []).length > 0;
  if (
    !loose &&
    config.count === "exact" &&
    !flatCursor &&
    (!grouped || exact) &&
    size !== want.length
  )
    out.push(`size ${size}, server ${want.length}`);
  // Without a count the list is as long as what was read: at its end the rest has to come by itself.
  if (config.count === "none" && !grouped && !loose && last === size - 1 && size < want.length)
    out.push(`the list ends at ${size} of ${want.length}`);
  const ids = rows.map((r) => r.rowId);
  if (new Set(ids).size !== ids.length)
    out.push(`duplicates ${ids.filter((id, i) => ids.indexOf(id) !== i).join(",")}`);
  const holes = rows.filter((r) => r.kind === "placeholder");
  if (holes.length > 0)
    out.push(
      `placeholders ${holes.length}/${rows.length}: ${holes
        .slice(0, 3)
        .map((r) => `${r.rowId}${r.kind === "placeholder" ? `:${r.state}` : ""}`)
        .join(",")}`,
    );
  const known = rows.findIndex((r) => r.kind !== "placeholder");
  if (known < 0) return out;
  const at = want.findIndex((w) => w.id === ids[known]);
  if (at < 0) return [...out, `row ${ids[known]} is not on the server's list`];
  if (
    !(loose && (grouped || config.detail || config.lines)) &&
    (!grouped || exact) &&
    at !== rowsStartIndex + known
  )
    out.push(`row ${ids[known]} shown at ${rowsStartIndex + known}, server ${at}`);
  for (let i = known; i < rows.length; i += 1) {
    const row = rows[i]!;
    const w = want[at + i - known];
    if (row.kind === "placeholder") continue;
    if (!w || w.id !== row.rowId) {
      out.push(`at ${rowsStartIndex + i}: shows ${row.rowId}, server ${w?.id ?? "nothing"}`);
      break;
    }
    // Live patches write the row and notify its cells; the snapshot keeps the older object.
    if (row.kind === "data" && grid.getCellValue(row.rowId, "v") !== w.row!.v)
      out.push(`${row.rowId}: v ${String(grid.getCellValue(row.rowId, "v"))}, server ${w.row!.v}`);
    if (row.kind === "child") {
      if (grid.getCellValue(row.rowId, "v") !== w.row!.v)
        out.push(
          `${row.rowId}: v ${String(grid.getCellValue(row.rowId, "v"))}, server ${w.row!.v}`,
        );
      if (row.posInSet !== w.pos || row.setSize !== w.size)
        out.push(`${row.rowId}: pos ${row.posInSet}/${row.setSize}, server ${w.pos}/${w.size}`);
    }
    if (row.kind === "data" && config.lines) {
      const count = w.row!.childCount ?? 0;
      if ((row.tree?.count ?? 0) !== count)
        out.push(`${row.rowId}: ${row.tree?.count} lines, server ${count}`);
      if (count > 0 && row.tree?.expanded !== server.opened.has(row.rowId))
        out.push(`${row.rowId}: lines expanded ${row.tree?.expanded}`);
    }
    if (row.kind === "group" && !config.uncounted && row.group.rowCount !== w.rowCount)
      out.push(`${row.rowId}: count ${row.group.rowCount}, server ${w.rowCount}`);
    if (row.kind === "group" && row.expanded !== w.expanded) out.push(`${row.rowId}: expanded`);
    if (
      (row.kind === "group" || (row.kind === "data" && grouped)) &&
      config.count === "exact" &&
      !config.uncounted &&
      (row.posInSet !== w.pos || row.setSize !== w.size)
    )
      out.push(`${row.rowId}: pos ${row.posInSet}/${row.setSize}, server ${w.pos}/${w.size}`);
  }
  const loaded = grid.getLoadedRowIds().length;
  if (!loose && config.count === "approximate" && (snap.totalCount ?? 0) < loaded)
    out.push(`about ${snap.totalCount} rows, ${loaded} are loaded`);
  const lastShown = rowsStartIndex + rows.length - 1;
  if (at + rows.length - known < want.length && lastShown >= size - 1 && !flatCursor)
    out.push(`ends at ${lastShown}, server has ${want.length}`);
  return out;
};

// ─── Run ──────────────────────────────────────────────────────────────────────
export interface Outcome {
  readonly failure?: string;
  readonly steps: number;
  readonly requests: number;
  readonly compared: number;
  readonly trace: readonly string[];
  /** Shift-ranges: made, those that had to read rows, and how many of these were selected. */
  readonly ranges: { made: number; read: number; selected: number };
  /** Actions that read the rows of the selection, and how many of them got the rows. */
  readonly actions: { made: number; ready: number };
}

export const describe_ = (r: Req): string =>
  `${r.at}ms ${r.path || "root"} ${
    r.range.kind === "offset" ? `${r.range.offset}+${r.range.limit}` : `c+${r.range.limit}`
  } ${r.reason?.kind}${r.aborted ? " aborted" : ""}${r.open ? " open" : ""}`;

export const soak = async (
  config: Config,
  seed: number,
  steps: number,
  only?: ReadonlySet<string>,
): Promise<Outcome> => {
  const rand = prng(seed);
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;
  const clock = new Clock();
  let server = new Server(rand, config.lines);
  const verbose = (globalThis as { SOAK_DEBUG?: string[] }).SOAK_DEBUG;
  const shifts: Shift[] = [];
  const noteShift = (patches: readonly LivePatch<Item>[]): void => {
    verbose?.push(`${clock.t} heard ${JSON.stringify(patches)}`);
    const kinds = patches.map(({ kind }) => kind);
    const counts = kinds.includes("row-insert") || kinds.includes("row-delete");
    if (counts || kinds.includes("row-move")) shifts.push({ at: clock.t, counts });
  };
  server.heard = noteShift;
  server.clash = config.odd === true;
  server.seed(config.rows, config.regions, config.accounts);
  let calm = !config.faults;
  /** A request failed: its block may be outside the visible rows, where nothing offers a retry. */
  let failed = false;
  const net: Net = {
    delay: () => 5 + int(calm ? 80 : 350),
    fate: () => {
      if (calm) return "ok";
      const r = rand();
      if (r < 0.1) {
        failed = true;
        return r < 0.06 ? "error" : "reject";
      }
      return r < 0.16 && (config.count === "exact" || config.pagination === "cursor")
        ? "short"
        : "ok";
    },
    lateRead: () => rand() < 0.5,
    honoursAbort: () => rand() < 0.5,
  };
  const log: Req[] = [];
  const trace: string[] = [];
  const shared: RequestScheduler | undefined = config.shared
    ? createRequestScheduler({ maxConcurrent: 2 })
    : undefined;
  const other = {};
  const grid = createGrid<Item>({
    adapter: adapterOn(server, config, clock, net, log),
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    prefetchRows: 20,
    overscanRows: 5,
    filterDebounceMs: config.select ? 100 : 0,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    initialState:
      config.initial ??
      ({
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        groupBy: config.groupBy.map((field) => ({ field })),
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      } as never),
    blockCache: { blockSize: config.blockSize, maxBlocks: config.maxBlocks },
    ...(shared ? { requestScheduler: shared } : {}),
    ...(config.detail ? { detailRows: true, detailRowEstimatedHeight: ROW } : {}),
    ...(config.select ? { selection: scopedSelection(config.select) } : {}),
    ...(config.lines ? { childRows: childRows() } : {}),
    ...(config.deferred ? { live: deferredLive({ maxPending: 60 }) } : {}),
    scrollOnQueryChange: config.top ? "top" : "keep",
  });
  const oracle = new SelectionOracle({ ...Sel.policies.library, ...config.select });
  if (verbose) {
    grid.diagnostics.subscribe((e) => {
      verbose.push(`${clock.t} ${JSON.stringify(e)}`);
    });
  }
  // A page that is cut short twice is an error too (D-P3-19), although each answer was `ok`.
  grid.diagnostics.subscribe((event) => {
    if ("outcome" in event && event.outcome === "error") failed = true;
  });
  let failure: string | undefined;
  const fail = (why: string): void => {
    failure ??= `${why} [t=${clock.t}]`;
  };
  if (config.lines) {
    // The warning comes right before the event of the request it is about.
    let duplicate = false;
    grid.diagnostics.subscribeWarnings((warning) => {
      duplicate = warning.kind === "duplicate-fetch";
    });
    grid.diagnostics.subscribe((event) => {
      if (!("reason" in event)) return;
      if (duplicate && event.reason.kind === "row-children")
        fail(`asked again for the lines of ${event.reason.parentId}, which it has`);
      duplicate = false;
    });
  }
  /** Open parents whose lines were read: a request that fails must not take them away. */
  const hadLines = new Set<string>();
  /** A sort on its way: where the user was. */
  let sorted: { readonly from: string; readonly top: number; readonly rows: unknown } | undefined;
  const oddChecks = (): void => {
    for (const id of hadLines) if (!server.opened.has(id)) hadLines.delete(id);
    for (const id of server.opened) {
      const lines = grid.getChildRowsState(id);
      if (lines === undefined) continue;
      if (lines.count > 0) hadLines.add(id);
      else if (lines.status === "error" && hadLines.has(id))
        fail(`the lines of ${id} went when reading them again failed`);
      else if (lines.status === "ready") hadLines.delete(id);
    }
  };
  /** At the publication that brings the sorted rows; later ones may follow rows above the window. */
  const sortCheck = (): void => {
    if (!sorted) return;
    const { queryState, viewport, rows } = grid.getSnapshot();
    if (rows === sorted.rows) return;
    if (queryState.kind === "success" && queryState.viewQueryKey !== sorted.from) {
      const last = Math.max(
        0,
        internalOf(grid)._displayRows().size() * ROW - viewport.containerHeight,
      );
      // Past the end it goes to the end. Lines (5 at most) and detail rows count for it once their
      // parents are loaded, which may be after the sort was published.
      const open = server.opened.size * 5 + (grid.getState().expandedDetail ?? []).length;
      const { scrollTop } = viewport;
      const atEnd = scrollTop < sorted.top && scrollTop <= last && scrollTop >= last - open * ROW;
      if (scrollTop !== sorted.top && !atEnd)
        fail(`a sort moved the scroll position from ${sorted.top} to ${scrollTop}, last ${last}`);
      sorted = undefined;
    }
  };
  if (config.odd) grid.subscribe(sortCheck);
  const always = (): void => {
    if (config.deferred) watchList();
    const open = log.some((req) => req.open);
    if (open || wasOpen) busyAt = clock.t;
    // Rows that left the viewport, for however short, may have been freed.
    const { top } = grid.getScroll();
    for (const at of shown?.rows.keys() ?? []) {
      if (scrolled && (at + 1) * ROW <= top) shown!.rows.delete(at);
      if (scrolled && at * ROW >= top + VISIBLE * ROW) shown!.rows.delete(at);
    }
    wasOpen = open;
    if (config.odd) oddChecks();
    if (server.strays.length > 0) fail(`lines asked for while collapsed: ${server.strays.join()}`);
    const ids = grid.getSnapshot().rows.map((r) => r.rowId);
    if (new Set(ids).size !== ids.length) fail("a row id is in the window twice");
    const running = log.filter((r) => r.open && !r.aborted);
    if (running.length > (shared ? 2 : 4)) fail(`${running.length} requests at once`);
    // A Shift-range or a selection may read what the grid is reading again: neither uses the other's answer.
    const keys = running
      .filter(({ reason }) => reason?.kind !== "aux")
      .map((r) => JSON.stringify([r.path, r.range, r.query.filter, r.query.sort]));
    // Deferred (ADR-0024, "What it costs"): a page asks for its row that waits to move at the place where
    // it went, and that place can be the last row of another page that the server cut short. So a single
    // row may be asked for twice at once, never three times, and nothing else.
    const twice = keys.filter((key, i) => keys.indexOf(key) !== i);
    const isAllowed =
      config.deferred &&
      new Set(twice).size === twice.length &&
      twice.every((key) => key.includes('"limit":1}'));
    if (twice.length > 0 && !isAllowed) fail(`same request twice at once: ${keys.join(" ")}`);
  };
  // ─── What the screen showed, while live changes wait ────────────────────────
  interface Screen {
    readonly top: number;
    /** Rows in the viewport by display index, with their values. */
    readonly rows: Map<number, { readonly id: string; readonly text: string }>;
    /** The list goes on, and nothing is drawn for its next place. */
    readonly endsEarly: boolean;
  }
  const screen = (): Screen => {
    const { rows, rowsStartIndex, viewport } = grid.getSnapshot();
    const first = Math.floor(viewport.scrollTop / ROW);
    const bottom = Math.min(first + VISIBLE, size());
    const endsEarly = !isGrouped() && rowsStartIndex + rows.length < bottom;
    const out: Screen = { top: first, rows: new Map(), endsEarly };
    rows.forEach((row, i) => {
      const at = rowsStartIndex + i;
      if (at < first || at >= first + VISIBLE) return;
      const text =
        row.kind === "group"
          ? `${row.group.rowCount} ${row.expanded}`
          : row.kind === "placeholder"
            ? row.state
            : `${String(grid.getCellValue(row.rowId, "v"))} ${String(grid.getCellValue(row.rowId, "n"))}`;
      out.rows.set(at, { id: row.rowId, text });
    });
    return out;
  };
  /** What was on screen when nothing was on its way, until the user asks for something else. */
  let shown: Screen | undefined;
  /** Rows compared, so that a check which never runs is noticed. */
  let compared = 0;
  /** When the user, or this test, last asked for something. */
  let askedAt = 0;
  let scrolled = false;
  /** The list was read again as a newer one, because the user scrolled past the loaded rows. */
  let newerList = false;
  /** The ids of a flat list when the first change came, while the server announces every change. */
  let frozen: readonly string[] | undefined;
  /** An insert, delete or move travelled: an answer may have had it before, and the size with it. */
  let blurred = false;
  let heardOf = 0;
  let restartedAt = -Infinity;
  /** When an answer was last on its way: the next request may follow within a frame. */
  let busyAt = 0;
  let wasOpen = false;
  const watchList = (): void => {
    for (; heardOf < log.length; heardOf += 1) {
      const { reason, aborted } = log[heardOf]!;
      if (clock.t < restartedAt + 100) continue; // the reason may be the one of before the stop
      if (aborted || reason?.kind !== "invalidate" || reason.detail !== "newer-list") continue;
      newerList = true;
      frozen = undefined;
      if (!grid.getSnapshot().live!.stale) fail("a newer list that the app was not told about");
    }
  };
  /**
   * The rows that were on screen are where they were, with the values they had. After a scroll that
   * holds for those that are still in the viewport, unless a newer list was read. Groups, detail and
   * child rows above can grow when their page lands: all rows move by the same number then, and the
   * scroll position with them.
   */
  const compareScreen = (): void => {
    watchList();
    // The window of a scroll is published up to a frame after it.
    if (!shown || grid.getScroll().top !== grid.getSnapshot().viewport.scrollTop) return;
    if (newerList) {
      // Without a scroll only because a refresh had read a row twice: one place of it was loading.
      // An apply can take a loaded row away as well, and the page with the next one is refused.
      const gaps =
        shown.endsEarly || [...shown.rows.values()].some(({ text }) => text === "loading");
      // Or because an apply took every row away, and the grid knows of one that it has not loaded:
      // that place would load for ever, and nothing is on screen that could jump.
      const isEmpty = shown.rows.size === 0;
      if (!scrolled && !gaps && !isEmpty) fail("a newer list without a scroll");
      shown = undefined;
      return;
    }
    const was = shown;
    const now = screen();
    const place = new Map([...now.rows].map(([at, { id }]) => [id, at]));
    const under = isGrouped()
      ? Infinity
      : (grid.getState().expandedDetail ?? []).length + (config.lines ? server.opened.size * 5 : 0);
    const shifts = new Set([0]);
    for (const [at, { id }] of was.rows) {
      const by = (place.get(id) ?? at) - at;
      if (Math.abs(by) <= under) shifts.add(by);
    }
    /** What is wrong when all rows moved by `by`. */
    const wrong = (by: number): string | undefined => {
      if (!scrolled && now.top - was.top !== by) return `moved from ${was.top} to ${now.top}`;
      for (const [at, before] of was.rows) {
        const after = now.rows.get(at + by);
        // A place that was still loading, or failed, may get its row.
        if (["loading", "error"].includes(before.text) || (after === undefined && scrolled))
          continue;
        if (after?.id === before.id && after.text === before.text) continue;
        return `at ${at}: ${JSON.stringify(before)} became ${JSON.stringify(after)}`;
      }
      return undefined;
    };
    // Without any row left there is nothing to tell a shift from.
    if (scrolled && under > 0 && ![...was.rows.values()].some(({ id }) => place.has(id))) {
      shown = undefined;
      return;
    }
    const found = [...shifts].map(wrong);
    if (!found.includes(undefined)) fail(`changed on its own ${found.join(" / ")}`);
    const by = [...shifts][found.indexOf(undefined)] ?? 0;
    for (const at of was.rows.keys()) {
      if (now.rows.has(at + by)) compared += 1;
      else was.rows.delete(at);
    }
  };
  /** At rest a list whose changes wait has no gaps, and it is the one of when the first of them came. */
  const compareList = (): void => {
    const { live, queryState } = grid.getSnapshot();
    // A failed page explains a gap, also one that the server cut short twice.
    if (live!.mode !== "defer" || queryState.kind !== "success") return;
    if (failed || queryState.blockError) return;
    const { top, rows } = screen();
    const count = Math.min(VISIBLE, size() - top);
    watchList();
    // The pages of one refresh may be from before and after a change that no message told yet.
    if (size() > 1 && rows.size < count && !silent && !blurred)
      fail(`${rows.size} rows on screen, ${count} fit`);
    const loading = [...rows].filter(([, { text }]) => text === "loading");
    if (loading.length > 0) fail(`still loading at rest: ${loading.map(([at]) => at).join()}`);
    if (isGrouped() || config.detail || config.lines) return;
    if (!live!.stale) {
      frozen = silent || blurred ? undefined : viewNow().map((row) => row.id);
      return;
    }
    if (silent || blurred) frozen = undefined;
    if (!frozen) return;
    for (const [at, { id, text }] of rows) {
      compared += 1;
      if (text !== "error" && frozen[at] !== id)
        fail(`at ${at}: ${id}, the list has ${frozen[at]}`);
    }
    if (
      config.count === "exact" &&
      config.pagination === "offset" &&
      size() !== Math.max(1, frozen.length)
    ) {
      fail(`size ${size()}, the list has ${frozen.length}`);
    }
  };
  /** With deferred changes values only grow, so an older one that comes back is seen. */
  let version = 0;
  const nextValue = (): number => {
    const v = int(1000);
    return config.deferred ? (version += 1) : v;
  };
  const values = (): Map<string, number> =>
    new Map(grid.getLoadedRows().map((row) => [row.id, row.v]));
  const applyPending = (): ReturnType<typeof grid.applyPending> => {
    const before = values();
    news += 1; // it may read the rows again, as `refresh()` does
    const result = grid.applyPending();
    for (const [id, v] of values()) {
      if (v < before.get(id)! && !crossed.has(id)) {
        fail(`${id}: ${before.get(id)} went back to ${v}`);
      }
    }
    if (onTheWay === 0) crossed.clear();
    return result;
  };
  /** Rows that moved to another group, as they were before. */
  const homes = new Map<string, Item>();
  /** `materialiseSelection` runs: an app does not ask for the same rows twice. */
  let reading = false;
  let saved:
    | { state: GridState<Item>; filter: string; groupBy: string[]; model: SavedModel; from: Server }
    | undefined;
  /** The server changed and nobody told the grid. */
  let silent = false;
  /** Something changed since everything was dropped: blocks out of the window may be old. */
  let loose = false;
  const size = (): number => Math.max(1, internalOf(grid)._displayRows().size());
  const scrollTo = (index: number): void =>
    void grid.setViewport({ scrollTop: Math.max(0, Math.min(index, size() - VISIBLE)) * ROW });
  const topRow = (): number => Math.floor(grid.getSnapshot().viewport.scrollTop / ROW);
  /** The last row that was ticked, and the query of that time. */
  let anchored: { readonly id: string; readonly query: string } | undefined;
  /** The Shift-range on its way. */
  let ranging:
    | {
        readonly target: string;
        readonly on: boolean;
        readonly limit: number;
        readonly between: readonly Want[];
        readonly shown: ReadonlySet<string>;
        readonly inSync: boolean;
        readonly loose: boolean;
        readonly silent: boolean;
        readonly news: number;
        /** Rows that the grid had not heard of at the gesture. */
        readonly unheard: ReadonlySet<string>;
        readonly from: string | undefined;
        readonly rows: ReadonlyMap<string, Item>;
      }
    | undefined;
  const ranges = { made: 0, read: 0, selected: 0 };
  const actions = { made: 0, ready: 0 };
  /** The ranges that had to read rows. */
  const reads = new Set<NonNullable<typeof ranging>>();
  /** A new value that moves nothing, for a row that has just been told of. */
  const valueOf = (row: Item): LivePatch<Item> => {
    const next = { ...row, v: nextValue() };
    server.rows[server.rows.indexOf(row)] = next;
    return { kind: "cell-update", rowId: row.id, field: "v", value: next.v, previousValue: row.v };
  };
  const queryText = (): string => {
    const { sort, groupBy } = grid.getState();
    const groups = (groupBy ?? []).map((g) => [g.field, g.direction ?? "asc"]);
    return JSON.stringify([grid.getEffectiveFilter() ?? null, sort ?? [], groups]);
  };
  const viewNow = (): Item[] =>
    server.view({
      ...(grid.getEffectiveFilter() ? { filter: grid.getEffectiveFilter()! } : {}),
      sort: grid.getState().sort ?? [],
    });
  const groupByNow = (): string[] => (grid.getState().groupBy ?? []).map((g) => String(g.field));
  const isGrouped = (): boolean => (grid.getState().groupBy ?? []).length > 0;
  const heard = (): boolean => server.observers.size > 0;

  // The channel of the patches keeps their order and may be slower than the answers. A patch names
  // positions of the view its change was made in: an adapter whose view changed since must ask for
  // an invalidate instead.
  let onTheWay = 0;
  /**
   * Rows whose patch travelled, or came while an answer did: nothing tells which of the two is newer
   * (D-P3-23), so an older value may show until the next patch.
   */
  const crossed = new Set<string>();
  const cross = (patches: readonly LivePatch<Item>[]): void => {
    for (const patch of patches) if ("rowId" in patch) crossed.add(patch.rowId);
  };
  /** What the grid has been told, or was asked to read again. */
  let news = 0;
  const emit = (patches: readonly LivePatch<Item>[]): void => {
    news += 1;
    if (log.some((r) => r.open)) cross(patches);
    server.emit(patches);
  };
  let lastArrival = 0;
  const viewKey = (): string =>
    JSON.stringify([grid.getEffectiveFilter(), grid.getState().sort, grid.getState().groupBy]);
  /** `least`: the patch is on its way for at least so long. */
  /** Rows that the server has and that no grid can know yet: the word of them is on its way. */
  const unheard = new Set<string>();
  const tell = (patches: readonly LivePatch<Item>[], least = 0): void => {
    const from = server;
    if (
      least === 0 &&
      (!config.extended || (onTheWay === 0 && rand() < (config.told ? 0.95 : 0.4)))
    ) {
      emit(patches);
      return;
    }
    cross(patches);
    if (patches.some((p) => p.kind !== "cell-update" && p.kind !== "row-update")) blurred = true;
    const madeIn = viewKey();
    lastArrival = Math.max(lastArrival, clock.t + least + int(300));
    onTheWay += 1;
    const came = patches.flatMap((p) => (p.kind === "row-insert" ? [p.rowId] : []));
    for (const id of came) unheard.add(id);
    clock.scheduleAfter(lastArrival - clock.t, () => {
      onTheWay -= 1;
      for (const id of came) unheard.delete(id);
      news += 1;
      const positions = patches.some((p) => p.kind !== "cell-update" && p.kind !== "row-update");
      // An answer may have counted the change already, and nothing in the patch tells: for a row that
      // is not loaded the count is off by one until the next answer (D-P3-23).
      if (positions) loose = true;
      if (positions && viewKey() !== madeIn) {
        for (const o of from.observers) o.onInvalidate?.("positions of an earlier view");
      } else from.emit(patches);
    });
  };

  const toggleLines = (rowId: string): void => {
    const flip = (): void => {
      if (!server.opened.delete(rowId)) server.opened.add(rowId);
    };
    flip();
    if (!grid.toggleChildren(rowId).ok) flip(); // on screen, but its view is gone
  };
  const expandedRow = (): Item | undefined => {
    const rows = server.rows.filter((row) => server.opened.has(row.id));
    return rows.length > 0 ? pick(rows) : undefined;
  };

  const ops: Record<string, () => void | Promise<void>> = {
    scroll: () => scrollTo(topRow() + int(30) - 12),
    jump: () => scrollTo(int(size())),
    end: () => scrollTo(size()),
    async fling() {
      const step = (rand() < 0.5 ? -1 : 1) * (10 + int(60));
      for (let i = 0; i < 8; i += 1) {
        scrollTo(topRow() + step);
        await clock.run(16, always);
      }
    },
    toggle() {
      const groups = grid.getSnapshot().rows.filter((r) => r.kind === "group");
      if (groups.length > 0) grid.toggleGroup(pick(groups).rowId);
    },
    toggleTwice() {
      const groups = grid.getSnapshot().rows.filter((r) => r.kind === "group");
      if (groups.length === 0) return;
      const { rowId } = pick(groups);
      grid.toggleGroup(rowId);
      grid.toggleGroup(rowId);
    },
    expandAll: () => void (isGrouped() && grid.expandAllGroups(rand() < 0.4 ? 0 : undefined)),
    collapseAll: () => void (isGrouped() && grid.collapseAllGroups(rand() < 0.4 ? 0 : undefined)),
    sort: () =>
      void grid.setSort(
        rand() < 0.3
          ? undefined
          : [{ field: pick(["n", "account"]) as "n", direction: pick(["asc", "desc"]) }],
      ),
    filter() {
      const before = JSON.stringify(grid.getEffectiveFilter());
      grid.setFilter(
        rand() < 0.4
          ? undefined
          : { kind: "predicate", predicate: { field: "n", op: "gte", value: int(110) } },
      );
      if (JSON.stringify(grid.getEffectiveFilter()) !== before) oracle.filterChanged();
    },
    groupBy() {
      if (config.groupBy.length === 0 && rand() < 0.7) return;
      const next = pick([
        [],
        ["region"],
        ["region", "account"],
        ["account"],
        ...(config.extended ? [["desk"], ["region", "account", "desk"]] : []),
      ]);
      const before = JSON.stringify(groupByNow());
      grid.setGroupBy(next.map((field) => ({ field: field as "region" })));
      if (JSON.stringify(groupByNow()) !== before) oracle.groupByChanged(server, next);
    },
    revalidate() {
      news += 1;
      grid.refresh();
    },
    reset() {
      news += 1;
      grid.refresh({ mode: "reset" });
      blurred = onTheWay > 0;
      hadLines.clear();
      loose = false;
    },
    invalidate() {
      news += 1;
      grid.invalidate("soak");
    },
    drift() {
      for (let i = 0; i < 1 + int(4); i += 1) {
        const r = rand();
        if (r < 0.4 && server.rows.length > 0) server.rows.splice(int(server.rows.length), 1);
        else if (r < 0.8) {
          const pos = rand() * server.rows.length;
          server.rows.push(server.make(pos, config.regions, config.accounts));
        } else if (server.rows.length > 0) {
          const j = int(server.rows.length);
          server.rows[j] = {
            ...server.rows[j]!,
            v: nextValue(),
            ...(config.lines ? { childCount: int(5), lineValue: int(100) } : {}),
          };
        }
      }
      silent = true;
      loose = true;
    },
    pushUpdate() {
      const j = int(server.rows.length);
      // Deferred: half of them around the pages that a scroll asks for next.
      const near = config.deferred && rand() < 0.5 ? viewNow()[topRow() + int(80) - 40] : undefined;
      const row = near ?? server.rows[j];
      if (!row) return;
      const next = { ...row, v: nextValue() };
      server.rows[server.rows.indexOf(row)] = next;
      if (!heard() && !config.extended) silent = true;
      tell([
        rand() < 0.5
          ? { kind: "cell-update", rowId: row.id, field: "v", value: next.v, previousValue: row.v }
          : { kind: "row-update", rowId: row.id, row: next, previousRow: row },
      ]);
    },
    /** A new value of the field that the filter names: the row may not match any more, or only now. */
    pushFiltered() {
      const row = pick(viewNow());
      if (!row) return;
      const next = { ...row, n: int(120) };
      server.rows[server.rows.indexOf(row)] = next;
      if (!heard() && !config.extended) silent = true;
      // The grid cannot know where the row is now, or whether it is in the view: a refresh tells.
      failed = true;
      loose = true;
      tell([
        rand() < 0.5
          ? { kind: "row-update", rowId: row.id, row: next, previousRow: row }
          : { kind: "cell-update", rowId: row.id, field: "n", value: next.n, previousValue: row.n },
      ]);
    },
    pushInsert() {
      loose = true;
      const top = viewNow()[topRow() + int(20) - 4];
      const pos = rand() < 0.6 && top ? top.pos + (rand() - 0.5) * 0.001 : rand() * config.rows;
      const row = server.make(pos, config.regions, config.accounts);
      server.rows.push(row);
      const index = viewNow().findIndex((r) => r.id === row.id);
      if (!heard() && !config.extended) silent = true;
      if (index >= 0) tell([{ kind: "row-insert", rowId: row.id, row, index }]);
    },
    pushDelete() {
      loose = true;
      const view = viewNow();
      const index = rand() < 0.6 ? Math.min(view.length - 1, topRow() + int(20)) : int(view.length);
      const row = view[index];
      if (!row) return;
      server.rows = server.rows.filter((r) => r.id !== row.id);
      if (!heard() && !config.extended) silent = true;
      tell([{ kind: "row-delete", rowId: row.id, row, index }]);
    },
    /** The end of the list goes while a refresh reads it: the last page is as long as the cap then. */
    async lastGoes() {
      scrollTo(size());
      await clock.run(600, always);
      const isKnown = onTheWay === 0 && !silent && !failed && !isGrouped() && !config.lines;
      news += 1;
      grid.refresh();
      await clock.run(int(600), always);
      const view = viewNow();
      if (view.length < 30) return;
      const patches: LivePatch<Item>[] = [];
      do {
        const row = view.pop()!;
        server.rows = server.rows.filter((r) => r !== row);
        patches.push({ kind: "row-delete", rowId: row.id, row, index: view.length });
      } while ((view.length - config.cap!) % config.blockSize !== 0);
      await quiet();
      // Before the patches: they have what they are about read again.
      if (isKnown && !failed) {
        const places = new Map(viewNow().map(({ id }, i) => [id, i]));
        const shown = grid.getSnapshot().rows.flatMap(({ rowId }) => places.get(rowId) ?? []);
        if (shown.some((place, i) => i > 0 && place <= shown[i - 1]!))
          fail(`not in the order of the list: ${shown.join()}`);
      }
      loose = true;
      tell(patches);
    },
    pushMove() {
      loose = true;
      const view = viewNow();
      const row = rand() < 0.6 ? view[topRow() + int(20)] : pick(view);
      const next = rand() < 0.6 ? view[topRow() + int(20)] : pick(view);
      if (!row || !next) return;
      const fromIndex = view.indexOf(row);
      const moved = { ...row, pos: next.pos + (rand() - 0.5) * 0.001 };
      server.rows[server.rows.indexOf(row)] = moved;
      const toIndex = viewNow().indexOf(moved);
      if (toIndex !== fromIndex) tell([{ kind: "row-move", rowId: row.id, fromIndex, toIndex }]);
    },
    /** Answers that contain the changes come first, their patches after them. */
    pushCounted() {
      loose = true;
      const patches: LivePatch<Item>[] = [];
      for (let i = 0; i < 1 + int(3); i += 1) {
        const view = viewNow();
        // Often near the end, where the length of the view is told.
        const near = (): number => (rand() < 0.5 ? view.length - 1 - int(4) : int(view.length));
        const at = near();
        const row = view[at];
        const next = view[near()];
        if (!row || !next) continue;
        const kind = pick(["insert", "delete", "move"]);
        if (kind === "insert") {
          const added = server.make(
            row.pos + (rand() - 0.5) * 0.001,
            config.regions,
            config.accounts,
          );
          server.rows.push(added);
          const index = viewNow().indexOf(added);
          if (index >= 0) patches.push({ kind: "row-insert", rowId: added.id, row: added, index });
        } else if (kind === "delete") {
          server.rows = server.rows.filter((r) => r.id !== row.id);
          patches.push({ kind: "row-delete", rowId: row.id, row, index: at });
        } else {
          const moved = { ...row, pos: next.pos + (rand() - 0.5) * 0.001 };
          server.rows[server.rows.indexOf(row)] = moved;
          const toIndex = viewNow().indexOf(moved);
          if (toIndex !== at)
            patches.push({ kind: "row-move", rowId: row.id, fromIndex: at, toIndex });
        }
      }
      if (rand() < 0.5) scrollTo(rand() < 0.5 ? size() : int(size()));
      if (rand() < 0.5) grid.refresh();
      for (const patch of patches) tell([patch], 1 + int(500));
    },
    focus() {
      const rows = grid.getSnapshot().rows.filter((row) => row.kind !== "detail");
      if (rows.length > 0) grid.focusCell(pick(rows).rowId, "n");
    },
    groupUpdate() {
      if (!isGrouped()) return;
      const groups = grid.getSnapshot().rows.filter((r) => r.kind === "group");
      if (groups.length === 0) return;
      const { group } = pick(groups);
      const grow = 1 + int(6);
      for (let i = 0; i < grow; i += 1) {
        const row = server.make(rand() * config.rows, config.regions, config.accounts);
        for (const p of group.path) (row as never as Record<string, unknown>)[p.field] = p.key;
        server.rows.push(row);
      }
      const now = viewNow().filter((r) =>
        group.path.every((p) => r[p.field as keyof Item] === p.key),
      );
      tell([
        {
          kind: "group-update",
          pathKey: encodePathKey(group.path.map((p) => ({ field: String(p.field), value: p.key }))),
          rowCount: now.length,
        },
      ]);
      loose = true;
      silent = true; // parents, full blocks and new sub-groups are not covered by the patch
    },
    async stopStart() {
      grid.stop();
      // Queued patches are dropped, and later ones are not heard: start() makes up for it.
      if (!config.extended) silent = true;
      await clock.run(int(300), always);
      restartedAt = clock.t;
      grid.start();
    },
    adapter() {
      server.observers.clear();
      server = new Server(rand, config.lines, server.nextId);
      server.heard = noteShift;
      server.clash = config.odd === true;
      server.seed(config.rows, config.regions, config.accounts);
      hadLines.clear();
      silent = false;
      grid.setAdapter(adapterOn(server, config, clock, net, log));
      oracle.reset();
    },
    retry: () => void grid.retry(),
    detail() {
      const rows = grid.getSnapshot().rows.filter((row) => row.kind === "data");
      if (config.detail && rows.length > 0) grid.toggleDetail(pick(rows).rowId);
    },
    tick() {
      const rows = grid.getSnapshot().rows.filter((row) => row.kind === "data");
      if (rows.length === 0) return;
      tickRow(pick(rows).rowId);
    },
    /** Lines are not rows of the query: ticking one does nothing. */
    tickLine() {
      const shown = grid.getSnapshot().rows.filter((row) => row.kind === "child");
      if (shown.length === 0) return;
      const before = grid.getSelection();
      const { rowId } = pick(shown);
      grid.selectRows([rowId]);
      if (grid.isRowSelected(rowId) || grid.getSelection() !== before)
        fail(`line ${rowId} was selected`);
    },
    /** By id, wherever the row is. */
    tickFar() {
      if (server.rows.length === 0) return;
      const { id } = pick(server.rows);
      // The grid takes a row that it does not know for one of the select-all: ticked all the same.
      tickRow(id, grid.getRow(id) === undefined && rand() < 0.5 ? true : undefined);
    },
    /** Again while the group of the first one is being looked up. */
    async tickFarTwice() {
      if (server.rows.length === 0) return;
      const first = pick(server.rows);
      tickRow(first.id);
      await clock.run(120 + int(250), always);
      const near = server.rows.filter((r) => r.region === first.region && r.id !== first.id);
      if (near.length > 0) tickRow(pick(near).id);
    },
    tickMany() {
      const rows = grid.getSnapshot().rows.filter((row) => row.kind === "data");
      const from = int(rows.length);
      const ids = rows.slice(from, from + 1 + int(8)).map((row) => row.rowId);
      const replace = rand() < 0.4;
      const paths = ids.map(pathOf);
      trace.push(`  ${ids.join()} on${replace ? ", nothing else" : ""}`);
      if (replace) oracle.reset();
      ids.forEach((id, i) => oracle.row(id, true, paths[i]));
      if (ids.length > 0 || replace) ranging = undefined;
      grid.selectRows(ids, { replace });
      oracle.recorded(grid, ids, pathOf);
      if (ids.length > 0) anchored = { id: ids.at(-1)!, query: queryText() };
    },
    /** Shift+click: from the last row that was ticked, or from one that is ticked first. */
    tickRange() {
      const rows = grid.getSnapshot().rows.filter((row) => row.kind === "data");
      if (rows.length === 0) return;
      const target = pick(rows).rowId;
      const from = grid.getSnapshot().selectionAnchorId;
      if (from === undefined) return;
      const limit = rand() < 0.15 ? 1 + int(12) : 1000;
      // While changes wait, a range is about the list on screen: the one of when the first of them came.
      const waits = grid.getSnapshot().live?.stale === true;
      const all =
        waits && frozen
          ? frozen.map((id, pos) => ({ kind: "data" as const, id, pos, size: frozen!.length }))
          : truth(server, grid);
      const list = all.filter((w) => w.kind === "data");
      const [a, b] = [from, target].map((id) => list.findIndex((w) => w.id === id)) as [
        number,
        number,
      ];
      const between =
        a < 0 || b < 0 ? [] : a <= b ? list.slice(a, b + 1) : list.slice(b, a + 1).reverse();
      // What the grid shows between the two, by its own index.
      const display = internalOf(grid)._displayRows();
      const [x, y] = [display.indexOf(from), display.indexOf(target)];
      const shown = new Set(
        x === undefined || y === undefined
          ? []
          : grid.getLoadedRowIds().filter((id) => {
              const at = display.indexOf(id);
              return at !== undefined && at >= Math.min(x, y) && at <= Math.max(x, y);
            }),
      );
      const loaded = new Set(grid.getLoadedRowIds());
      const inBetween = new Set(between.map((w) => w.id));
      // The grid may be behind the server: then its display is what the user sees.
      const place = (id: string): number => all.findIndex((w) => w.id === id);
      const inSync =
        (!waits || frozen !== undefined) &&
        between.length > 0 &&
        [...shown].every(
          (id) => Math.abs(place(id) - place(from)) === Math.abs(display.indexOf(id)! - x!),
        ) &&
        [...shown].every((id) => inBetween.has(id)) &&
        between.every((w) => shown.has(w.id) || !loaded.has(w.id));
      const on = oracle.policy.rangeMode === "replace-layer" || !grid.isRowSelected(target);
      ranging = {
        target,
        on,
        limit,
        between,
        shown,
        inSync,
        loose,
        silent,
        news,
        unheard: new Set(unheard),
        from: anchored?.id === from && anchored.query === queryText() ? from : undefined,
        rows: new Map(server.rows.map((row) => [row.id, row])),
      };
      trace.push(
        `  ${from} to ${target} ${on ? "on" : "off"}, ${between.length} rows, ${shown.size} shown`,
      );
      void selectRange(grid, target, { limit });
      ranges.made += 1;
      const started = ranging;
      if (!grid.getSnapshot().rangeResolving) return;
      ranges.read += 1;
      if (started) reads.add(started);
    },
    /** A range over rows that are not loaded, and changes of every kind while it is read. */
    async rangeFar() {
      if (isGrouped() && rand() < 0.7) grid.expandAllGroups();
      await ops.reset!();
      const down = rand() < 0.5;
      await clock.run(300, always);
      if (!down) scrollTo(size());
      await clock.run(400, always);
      await ops.tick!();
      await clock.run(200, always);
      scrollTo(down ? size() - int(15) : int(8));
      await clock.run(500, always);
      await ops.tickRange!();
      if (rand() < 0.5) {
        // One change only, and nothing that ends the range: its answer has to be judged.
        await clock.run(int(60), always);
        trace.push(`  ${clock.t} meanwhile only swapInside`);
        if (grid.getSnapshot().rangeResolving) swap(true);
        return;
      }
      for (let i = int(5); i > 0 && grid.getSnapshot().rangeResolving; i -= 1) {
        const name = pick([
          "swapInside",
          "swapInside",
          "pushInsert",
          "pushDelete",
          "pushMove",
          "pushUpdate",
          "regroup",
          "groupUpdate",
          "toggle",
          "expandAll",
          "collapseAll",
          "scroll",
          "invalidate",
          "lateInsert",
          "pushUpdate",
          "scroll",
        ]);
        trace.push(`  ${clock.t} meanwhile ${name}`);
        await ops[name]!();
        await clock.run(int(60), always);
      }
    },
    swapInside: () => swap(false),
    /** The patch of a row that is on display already comes late. */
    lateInsert() {
      const shown = grid.getSnapshot().rows.filter((row) => row.kind === "data");
      if (!isGrouped() || shown.length === 0) return;
      const row = server.rows.find((r) => r.id === pick(shown).rowId);
      if (row) tell([{ kind: "row-insert", rowId: row.id, row, index: viewNow().indexOf(row) }]);
    },
    tickGroup() {
      const groups = grid.getSnapshot().rows.filter((row) => row.kind === "group");
      if (groups.length === 0) return;
      const { group, rowId } = pick(groups);
      const mode = pick(["all", "none"] as const);
      oracle.believe(grid);
      if (!toggleGroupSelection(grid, rowId, mode).ok) return;
      ranging = undefined;
      trace.push(`  ${rowId} ${mode}`);
      oracle.group(
        group.path.map((p) => p.key as string | null),
        mode === "all",
      );
    },
    selectAll() {
      ranging = undefined;
      grid.selectAllMatching();
      oracle.reset(true);
    },
    clearSelection() {
      ranging = undefined;
      grid.clearSelection();
      oracle.reset();
    },
    /** A row moves to another group; one that did may move back. */
    regroup() {
      const [away] = rand() < 0.5 ? (pick([...homes, undefined]) ?? []) : [];
      const ticked = server.rows.filter((r) => oracle.ids.has(r.id));
      const row =
        server.rows.find((r) => r.id === away) ??
        (ticked.length > 0 && rand() < 0.5 ? pick(ticked) : pick(server.rows));
      if (!row) return;
      const { region, account } =
        homes.get(row.id) ?? server.make(0, config.regions, config.accounts);
      if (!homes.delete(row.id)) homes.set(row.id, row);
      const next = { ...row, region, account };
      const fromIndex = viewNow().indexOf(row);
      server.rows[server.rows.indexOf(row)] = next;
      trace.push(`  ${row.id} from ${row.region}/${row.account} to ${region}/${account}`);
      const toIndex = viewNow().indexOf(next);
      if (!heard() && !config.extended) silent = true;
      loose = true;
      tell([
        { kind: "row-update", rowId: row.id, row: next, previousRow: row },
        ...(fromIndex === toIndex
          ? []
          : [{ kind: "row-move" as const, rowId: row.id, fromIndex, toIndex }]),
      ]);
    },
    /** The groups in the other order. */
    groupOrder() {
      const now = grid.getState().groupBy ?? [];
      if (now.length === 0) return;
      const level = int(now.length);
      grid.setGroupBy(
        now.map((g, i) =>
          i === level ? { ...g, direction: g.direction === "desc" ? "asc" : "desc" } : g,
        ),
      );
    },
    /** `getState`, sometimes while a typed filter waits. */
    save() {
      const filter = JSON.stringify(grid.getEffectiveFilter());
      const typed = rand() < 0.3;
      if (typed)
        grid.setFilter(
          rand() < 0.5
            ? undefined
            : { kind: "predicate", predicate: { field: "n", op: "gte", value: int(110) } },
          { debounce: true },
        );
      const state = JSON.parse(JSON.stringify(grid.getState())) as GridState<Item>;
      oracle.believe(grid);
      saved = { state, filter, groupBy: groupByNow(), model: oracle.save(), from: server };
      if (typed && JSON.stringify(grid.getEffectiveFilter()) !== filter) oracle.filterChanged();
    },
    /** A saved state, or only its selection under the query of today. */
    restore() {
      if (saved === undefined) return;
      const { state, filter, groupBy, model, from } = saved;
      const all = rand() < 0.5;
      const result = all
        ? grid.applyState(state)
        : grid.applyState({ selection: state.selection }, { partial: true });
      if (!result.ok) fail(`applyState: ${result.error.message}`);
      const same =
        from === server && // another adapter has other data
        JSON.stringify(grid.getEffectiveFilter()) === filter &&
        (model.groups.length === 0 || JSON.stringify(groupByNow()) === JSON.stringify(groupBy));
      trace.push(`  ${all ? "state" : "selection"}, ${same ? "same" : "other"} query`);
      oracle.restore(model, same, server, groupByNow());
    },
    /** A state that nobody can have saved changes nothing. */
    corrupt() {
      const before = JSON.stringify(grid.getState());
      const selection = pick(malformed(grid.getState().selection));
      const filter = { kind: "predicate", predicate: { field: "n", op: "lt", value: 5 } } as const;
      if (grid.applyState({ filter, selection: selection as never }, { partial: true }).ok)
        fail(`accepted ${JSON.stringify(selection)}`);
      if (JSON.stringify(grid.getState()) !== before) fail("a refused state changed the grid");
    },
    materialise() {
      if (reading) return;
      reading = true;
      void materialiseSelection(grid, { limit: 100_000 }).then(() => (reading = false));
    },
    /** An action reads its rows while others come and go, also between two of its pages. */
    async act() {
      if (reading || grid.getSnapshot().rangeResolving) return;
      reading = true;
      const chosen = (): Set<string> => {
        const inView = new Set(viewNow());
        const groupBy = groupByNow();
        return new Set(
          server.rows
            .filter((row) => oracle.isSelected(row, groupBy, inView.has(row)))
            .map((row) => row.id),
        );
      };
      const moments = [chosen()];
      const dropped: string[] = [];
      const stop = grid.events.selectionPruned.subscribe((e) => void dropped.push(...e.ids));
      let result: Awaited<ReturnType<typeof materialiseSelection<Item>>> | undefined;
      const picked = grid.getSelection();
      void materialiseSelection(grid, { limit: 100_000 }).then((r) => (result = r));
      actions.made += 1;
      for (let i = int(4); i > 0 && result === undefined; i -= 1) {
        await clock.run(int(120), always);
        const name = pick([
          "pushDelete",
          "pushInsert",
          "deleteTicked",
          "drop",
          "overBoundary",
          "overBoundary",
        ]);
        await ops[name]!();
        trace.push(`  ${clock.t} meanwhile ${name}${silent ? ", unheard" : ""}`);
        moments.push(chosen());
      }
      for (let i = 0; i < 200 && result === undefined; i += 1) await clock.run(100, always);
      stop();
      reading = false;
      if (result === undefined) {
        fail("an action has no answer");
        return;
      }
      trace.push(`  ${clock.t} action: ${result.status}, ${moments.length - 1} changes`);
      if (result.status !== "ready") return;
      actions.ready += 1;
      // Only its own gestures count: a live delete takes a row out, and nothing else does.
      const got = result.rows.map((row) => row.id);
      if (new Set(got).size !== got.length) fail("an action has a row twice");
      const always_ = [...moments[0]!].filter((id) => moments.every((m) => m.has(id)));
      const missing = always_.filter((id) => !got.includes(id));
      if (missing.length > 0) fail(`an action misses ${missing.join()}`);
      const extra = got.filter((id) => !moments.some((m) => m.has(id)));
      if (extra.length > 0) fail(`an action has ${extra.join()}, not selected`);
      const lost = dropped.filter((id) => server.rows.some((row) => row.id === id));
      if (lost.length > 0 && picked.include.has(lost[0]!)) fail(`pruned ${lost.join()}, it exists`);
    },
    /** A ticked row is deleted, announced. */
    deleteTicked() {
      const view = viewNow();
      const row = server.rows.find((r) => grid.getSelection().include.has(r.id));
      if (!row) return;
      server.rows = server.rows.filter((r) => r !== row);
      if (!heard() && !config.extended) silent = true;
      if (isGrouped() || !view.includes(row)) loose = true;
      tell([{ kind: "row-delete", rowId: row.id, row, index: Math.max(0, view.indexOf(row)) }]);
    },
    /**
     * A row moves from the end to the front while one at the front goes, and maybe one comes at the
     * end: the pages behind the first one are where they were.
     */
    overBoundary() {
      const view = viewNow();
      if ((grid.getState().sort ?? []).length > 0 || view.length < 25) return;
      const [gone, moved] = [view[int(5)]!, view[view.length - 1 - int(5)]!];
      const front = { ...moved, pos: view[0]!.pos - 1 };
      const patches: LivePatch<Item>[] = [
        { kind: "row-delete", rowId: gone.id, row: gone, index: view.indexOf(gone) },
        { kind: "row-move", rowId: moved.id, fromIndex: view.indexOf(moved) - 1, toIndex: 0 },
      ];
      server.rows = server.rows.filter((r) => r !== gone).map((r) => (r === moved ? front : r));
      if (rand() < 0.5) {
        const base = server.make(config.rows * 3, config.regions, config.accounts);
        const row = { ...base, n: moved.n };
        server.rows.push(row);
        patches.push({ kind: "row-insert", rowId: row.id, row, index: viewNow().indexOf(row) });
      }
      loose = true;
      if (rand() < 0.3 || !heard()) silent = true;
      else server.emit(patches);
    },
    /** A row is deleted, and nobody says so. */
    drop() {
      const row = pick(server.rows);
      server.rows = server.rows.filter((r) => r !== row);
      silent = true;
      // In a group out of view, that `invalidate` reads only when the user gets there (E-25).
      loose = true;
    },
    lines() {
      const parents = grid.getSnapshot().rows.filter((row) => row.kind === "data" && row.tree);
      if (parents.length > 0) toggleLines(pick(parents).rowId);
    },
    linesTwice() {
      const parents = grid.getSnapshot().rows.filter((row) => row.kind === "data" && row.tree);
      if (parents.length === 0) return;
      const { rowId } = pick(parents);
      toggleLines(rowId);
      toggleLines(rowId);
    },
    linesRetry() {
      for (const row of grid.getSnapshot().rows)
        if (row.kind === "child" && row.status === "error") grid.retryChildren(row.parentRowId);
    },
    /** A sort with nothing else going on: the scroll position stays, or goes to the top. */
    async sortOnly() {
      const { queryState, rows } = grid.getSnapshot();
      if (queryState.kind !== "success" || onTheWay > 0) return;
      const top = config.top ? 0 : grid.getScroll().top;
      sorted = { from: queryState.viewQueryKey, top, rows };
      grid.setSort([
        { field: pick(["n", "account"]) as "n", direction: pick(["asc", "desc"]) },
        { field: "region", direction: pick(["asc", "desc"]) },
      ]);
      await clock.run(400, always);
      sorted = undefined;
    },
    /** Refused: the view stays as it is, and expanding its groups asks for nothing by itself. */
    async groupByNothing() {
      if (grid.setGroupBy([{ field: "nope" as "region" }]).ok) fail("grouped by an unknown field");
      if (isGrouped()) return;
      const all = rand() < 0.7;
      if (all) grid.expandAllGroups();
      else grid.setGroupExpansion(['group:region:string:"R0001"']);
    },
    /** For a while the server ignores `groupBy`. */
    flatAnswers() {
      server.ignoresGroupBy = true;
      failed = true; // what was asked meanwhile needs a retry or a refresh
    },
    /** The parent says that it has another number of lines. */
    pushCount() {
      const row = rand() < 0.7 ? expandedRow() : pick(viewNow());
      if (!row) return;
      const next = { ...row, childCount: int(5) };
      server.rows[server.rows.indexOf(row)] = next;
      if (!heard() && !config.extended) silent = true;
      tell([
        rand() < 0.5
          ? {
              kind: "cell-update",
              rowId: row.id,
              field: "childCount",
              value: next.childCount,
              previousValue: row.childCount,
            }
          : { kind: "row-update", rowId: row.id, row: next, previousRow: row },
      ]);
    },
    /** The app split a parent, and says so. */
    linesInvalidate() {
      const row = expandedRow();
      if (!row) return;
      server.rows[server.rows.indexOf(row)] = { ...row, lineValue: int(100) };
      grid.invalidateRow(row.id);
      hadLines.delete(row.id);
    },
    applyPending: () => void applyPending(),
    /** The user switches the live mode; back in `apply` nothing waits. */
    liveMode() {
      // A gap that a change nobody told of left in `apply` mode needs a refresh, like a failed page.
      failed ||= [...screen().rows.values()].some(({ text }) => text === "loading");
      const isDeferred = grid.getSnapshot().live?.mode === "defer";
      if (isDeferred) news += 1; // `apply` shows what waits, and may read the rows again
      grid.setLiveMode(isDeferred ? "apply" : "defer");
    },
    /** Another apply soon after one, with a change and a scroll between them. */
    async twoApplies() {
      void applyPending();
      await clock.run(int(100), always);
      await ops.pushInsert!();
      scrollTo(topRow() + int(60) - 30);
      await clock.run(int(40), always);
      if (rand() < 0.5) scrollTo(int(size()));
      await clock.run(int(60), always);
      void applyPending();
    },
    /** A filter that is taken back before its answer, then a change. */
    async undone() {
      const before = grid.getEffectiveFilter();
      await ops.filter!();
      await clock.run(int(60), always);
      grid.setFilter(before);
      await clock.run(rand() < 0.5 ? 0 : int(400), always);
      await ops[pick(["pushInsert", "pushDelete", "pushMove", "pushUpdate"])]!();
    },
    /** The server changes right after an apply, or while that reads blocks again, and invalidates. */
    async invalidateAfterApply() {
      const wasIdle =
        !log.some((req) => req.open) &&
        !shared?.getMetrics().queued &&
        clock.t - Math.max(busyAt, askedAt) > 40;
      shown = undefined;
      askedAt = clock.t;
      let isDone = false;
      void Promise.resolve(applyPending()).then(() => (isDone = true));
      if (rand() < 0.5) await clock.run(int(120), always);
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
      const { live, queryState } = grid.getSnapshot();
      const { top } = grid.getScroll();
      const isShown = top === grid.getSnapshot().viewport.scrollTop;
      const isList = live!.mode === "defer" && !live!.stale && queryState.kind === "success";
      // An apply next to an error reads again: its answer is still to come. So do the lines
      // of a parent that it changed.
      if (wasIdle && isDone && isList && isShown && !failed && !config.lines) {
        shown = screen();
        scrolled = newerList = false;
      }
      const view = viewNow();
      for (const row of view.slice(topRow() + int(6), topRow() + VISIBLE)) {
        server.rows[server.rows.indexOf(row)] = { ...row, v: nextValue() };
      }
      const near = view[Math.min(view.length - 1, topRow() + int(VISIBLE))];
      server.rows.push(
        server.make((near?.pos ?? 0) + 1e-5 * rand(), config.regions, config.accounts),
      );
      loose = true;
      frozen = undefined;
      const from = server;
      const say = (): void => {
        for (const o of from.observers) o.onInvalidate?.("changed");
        if (from === server && !heard()) silent = true;
      };
      // Not before a patch that is on its way: the channel keeps the order, and no grid could tell that a
      // value which comes last is the older one.
      if (onTheWay === 0) return say();
      blurred = true;
      onTheWay += 1;
      clock.scheduleAfter(lastArrival - clock.t, () => {
        onTheWay -= 1;
        news += 1;
        say();
      });
    },
    markStale: () => void grid.markStale("soak"),
    /** A patch waits for a row whose value changes again before the user scrolls to it. */
    async overtaken() {
      const ahead = topRow() + 20 + int(40);
      for (const row of viewNow().slice(ahead, ahead + 4)) {
        const at = server.rows.indexOf(row);
        const next = { ...row, v: nextValue() };
        const told = { rowId: row.id, field: "v" as const, value: next.v, previousValue: row.v };
        if (onTheWay === 0) emit([{ kind: "cell-update", ...told }]);
        server.rows[at] = { ...next, v: nextValue() };
      }
      silent = true;
      await clock.run(int(400), always);
      scrollTo(ahead - int(8));
    },
    /** Rows appear above without a word: the next page repeats rows on screen, with other values. */
    repeated() {
      const view = viewNow();
      for (const row of view.slice(topRow(), topRow() + VISIBLE)) {
        server.rows[server.rows.indexOf(row)] = { ...row, v: nextValue() };
      }
      const pos = (view[0]?.pos ?? 0) - 1;
      for (let i = 0; i < 4 + int(16); i += 1) {
        server.rows.push(server.make(pos - i - rand(), config.regions, config.accounts));
      }
      silent = true;
      loose = true;
      scrollTo(topRow() + 4 + int(8));
    },
    /** An expanded parent moves or vanishes. */
    parentGone() {
      const row = expandedRow();
      if (!row) return;
      loose = true;
      const view = viewNow();
      const index = view.indexOf(row);
      if (index < 0) return;
      if (!heard() && !config.extended) silent = true;
      if (rand() < 0.5) {
        server.rows = server.rows.filter((r) => r.id !== row.id);
        tell([{ kind: "row-delete", rowId: row.id, row, index }]);
        return;
      }
      const moved = { ...row, pos: pick(view).pos + 0.0005 };
      server.rows[server.rows.indexOf(row)] = moved;
      const toIndex = viewNow().indexOf(moved);
      if (toIndex !== index) tell([{ kind: "row-move", rowId: row.id, fromIndex: index, toIndex }]);
    },
    neighbour() {
      if (!shared) return;
      for (let i = 0; i < 3; i += 1)
        void shared
          .schedule(() => new Promise<void>((r) => clock.scheduleAfter(100 + int(200), r)), {
            owner: other,
            priority: pick(["visible", "overscan", "prefetch"]),
            signal: new AbortController().signal,
          })
          .catch(() => {});
    },
  };
  /** A gesture is about the group that the grid heard of last for a ticked row, or shows for others. */
  const pathOf = (id: string): readonly (string | null)[] | undefined => {
    const { include, exclude } = grid.getSelection();
    const recorded = include.get(id) ?? exclude.get(id);
    if (recorded != null) return decodePathKey(recorded).map((part) => part.value as string | null);
    const row = grid.getRow(id);
    return row && SelectionOracle.pathOf(row, groupByNow());
  };
  /** The end of a Shift-range, against the rows that were between its ends when it was made. */
  grid.events.rangeSelect.subscribe(({ rowId, result }) => {
    const was = ranging;
    ranging = undefined;
    if (!was || was.target !== rowId) {
      fail(`a range to ${rowId} landed late`);
      return;
    }
    const now = new Map(server.rows.map((row) => [row.id, row]));
    const changed = (id: string): boolean => now.get(id) !== was.rows.get(id);
    const still = now.size === was.rows.size && ![...now.keys()].some(changed);
    trace.push(
      `  ${clock.t} range from ${was.from ?? "nothing"} to ${rowId}: ${result.status}${result.status === "ok" ? ` ${result.count}${result.reason ?? ""}` : ""}`,
    );
    const pathThen = (id: string) =>
      pathOf(id) ??
      (was.rows.has(id) ? SelectionOracle.pathOf(was.rows.get(id)!, groupByNow()) : undefined);
    if (result.status === "error") {
      // Nothing changed on the server, and the grid showed what it has (also of what is not loaded,
      // such as the size of a group): no reason to give up.
      if (result.error.kind === "adapter" && still && was.inSync && !was.loose && was.news === news)
        fail(`range to ${rowId}: ${result.error.message}`);
      return;
    }
    if (result.status === "stale-anchor") {
      // One that is not loaded any more may have moved since it was.
      if (
        was.from !== undefined &&
        was.shown.has(was.from) &&
        was.inSync &&
        still &&
        was.news === news
      )
        fail(`anchor ${was.from} called stale`);
      // On the anchor itself it says the same as a range that is known: this row, and no more of the last one.
      if (rowId === was.from && oracle.policy.rangeMode === "replace-layer")
        oracle.range(rowId, [[rowId, pathThen(rowId)]], was.on);
      else oracle.row(rowId, was.on, pathThen(rowId));
      oracle.layer = undefined;
      anchored = { id: rowId, query: queryText() };
      return;
    }
    if (was.from === undefined) fail(`a range from a stale anchor to ${rowId}`);
    if (reads.has(was)) ranges.selected += 1;
    // Everything that changed on the server has been announced by now.
    const told = !silent && !was.silent && onTheWay === 0;
    const got = result.ids.map((ref) => ref.id);
    const gone = (id: string): boolean => !now.has(id);
    const want = was.between.map((w) => w.id);
    if (was.inSync) {
      const allowed = new Set(want);
      const strays = got.filter((id) => !allowed.has(id));
      if (strays.some((id) => told || !changed(id)))
        fail(`range to ${rowId} selected ${strays.join()}, not between`);
      const nearest =
        result.reason === "limit"
          ? want.slice(0, was.limit)
          : result.capped
            ? want.slice(0, Math.max(-1, ...got.map((id) => want.indexOf(id))) + 1)
            : want;
      // A row that the grid hears of after the gesture is not one that the user covered.
      const missed = nearest.filter(
        (id) => !got.includes(id) && !was.unheard.has(id) && (told ? !gone(id) : !changed(id)),
      );
      if (missed.length > 0) fail(`range to ${rowId} missed ${missed.join()}`);
    } else {
      const missed = [...was.shown].filter((id) => !got.includes(id) && !gone(id));
      // A deleted row may have come back since.
      if (!result.capped && missed.some((id) => !changed(id)))
        fail(`range to ${rowId} missed ${missed.join()}, on display`);
    }
    if (got.length > was.limit) fail(`range of ${got.length}, limit ${was.limit}`);
    if (new Set(got).size !== got.length) fail("a range has a row twice");
    oracle.range(
      was.from!,
      got.map((id) => [id, pathThen(id)] as const),
      was.on,
    );
    if (was.on) oracle.recorded(grid, got, pathThen);
    if (oracle.policy.rangeMode === "toggle-to-target")
      anchored = { id: rowId, query: queryText() };
  });
  const tickRow = (id: string, on = !grid.isRowSelected(id)): void => {
    const sent = log.length;
    trace.push(`  ${id} ${on ? "on" : "off"} in ${pathOf(id)?.join("/")}`);
    oracle.row(id, on, pathOf(id));
    ranging = undefined;
    if (on) grid.selectRows([id]);
    else grid.deselectRows([id]);
    if (on) oracle.recorded(grid, [id], pathOf);
    const isListed = grid.getRow(id) !== undefined || viewNow().some((row) => row.id === id);
    if (on && !isListed && !grid.getSelection().include.has(id)) fail(`${id} was ticked in vain`);
    anchored = { id, query: queryText() };
    if (log.length !== sent) fail("a row toggle sent a request");
  };
  /** One row leaves the range that is being read, and another one comes, all of it announced. */
  const swap = (atOnce: boolean): void => {
    const inside = (ranging?.between ?? []).filter((w) => !ranging!.shown.has(w.id));
    const view = viewNow();
    const old = server.rows.find((row) => row.id === inside[int(inside.length)]?.id);
    const next = server.rows.find((row) => row.id === inside[int(inside.length)]?.id);
    if (!old || !next || old === next) return;
    const patches: LivePatch<Item>[] = [];
    const index = view.indexOf(old);
    if (rand() < 0.5) {
      server.rows = server.rows.filter((row) => row !== old);
      patches.push({ kind: "row-delete", rowId: old.id, row: old, index });
    } else {
      const away = { ...old, pos: rand() < 0.5 ? -1 : config.rows * 2, n: next.n };
      server.rows[server.rows.indexOf(old)] = away;
      const toIndex = viewNow().indexOf(away);
      patches.push({ kind: "row-move", rowId: old.id, fromIndex: index, toIndex });
    }
    const outside = view.filter((row) => !ranging!.between.some((w) => w.id === row.id));
    const place = {
      pos: next.pos + 0.0001,
      n: next.n,
      region: next.region,
      account: next.account,
    };
    if (rand() < 0.5 || outside.length === 0) {
      const row = {
        ...server.make(0, config.regions, config.accounts),
        ...place,
        desk: next.desk,
      };
      server.rows.push(row);
      patches.push({ kind: "row-insert", rowId: row.id, row, index: viewNow().indexOf(row) });
      if (rand() < 0.5) patches.push(valueOf(row));
    } else {
      const from = pick(outside);
      const fromIndex = viewNow().indexOf(from);
      const row = { ...from, ...place, desk: next.desk };
      server.rows[server.rows.indexOf(from)] = row;
      patches.push({ kind: "row-update", rowId: row.id, row, previousRow: from });
      const toIndex = viewNow().indexOf(row);
      if (rand() < 0.7) patches.push({ kind: "row-move", rowId: row.id, fromIndex, toIndex });
      // Its place in the view is not told: a refresh has to make up for it.
      else failed = true;
      if (rand() < 0.5) patches.push(valueOf(row));
    }
    if (!heard() && !config.extended) silent = true;
    if (isGrouped()) loose = true;
    if (atOnce) {
      news += 1;
      server.emit(patches);
    } else tell(patches);
  };
  const weights: [string, number][] = [
    ["scroll", 10],
    ["jump", 6],
    ["end", 2],
    ["fling", 4],
    ["toggle", 10],
    ["toggleTwice", 2],
    ["expandAll", 2],
    ["collapseAll", 1],
    ["sort", 2],
    ["filter", 2],
    ["groupBy", 1],
    ["revalidate", 4],
    ["reset", 1],
    ["invalidate", 3],
    ["drift", 4],
    ["pushUpdate", 3],
    ["pushInsert", 4],
    ["pushDelete", 4],
    ["groupUpdate", 2],
    ["stopStart", 1],
    ["adapter", 0.3],
    ["retry", 1],
    ["neighbour", 3],
    ["detail", 6],
    ...(config.extended
      ? ([
          ["pushMove", 4],
          ["focus", 3],
        ] as [string, number][])
      : []),
    ...(config.select
      ? ([
          ["tick", 10],
          ["tickFar", 2],
          ["tickFarTwice", 2],
          ["groupOrder", 2],
          ["save", 3],
          ["restore", 3],
          ["corrupt", 1],
          ["materialise", 1],
          ["act", 5],
          ["pushFiltered", 5],
          ...(config.lines ? [["tickLine", 3] as [string, number]] : []),
          ["tickMany", 4],
          ["tickRange", 5],
          ["rangeFar", 10],
          ["tickGroup", 8],
          ["selectAll", 3],
          ["clearSelection", 1],
          ["regroup", 6],
          ["filter", 2],
          ["groupBy", 2],
        ] as [string, number][])
      : []),
    ...(config.counting && config.cap ? ([["lastGoes", 8]] as [string, number][]) : []),
    ...(config.counted ? ([["pushCounted", 20]] as [string, number][]) : []),
    ...(config.deferred
      ? ([
          ["applyPending", 6],
          ["liveMode", 1],
          ["markStale", 1],
          ["pushUpdate", 12],
          ["pushInsert", 4],
          ["scroll", 20],
          ["drift", 8],
          ["overtaken", 6],
          ["invalidateAfterApply", 6],
          ["repeated", 4],
          ...(config.more ? [["twoApplies", 5] as [string, number]] : []),
          ...(config.more && !config.select ? [["undone", 5] as [string, number]] : []),
        ] as [string, number][])
      : []),
    ...(config.odd
      ? ([
          ["sortOnly", 6],
          ["groupByNothing", 3],
          ["flatAnswers", 2],
        ] as [string, number][])
      : []),
    ...(config.lines
      ? ([
          ["lines", 14],
          ["linesTwice", 2],
          ["linesRetry", 2],
          ["linesInvalidate", 2],
          ["pushCount", 4],
          ["parentGone", 2],
        ] as [string, number][])
      : []),
  ];
  /** Read everything again: with deferred changes that is what `applyPending` is for. */
  const rereads = new Set(["revalidate", "reset", "invalidate"]);
  const groupOnly = new Set(["toggle", "toggleTwice", "expandAll", "collapseAll", "groupUpdate"]);
  const untold = new Set([
    "invalidateAfterApply",
    "drift",
    "overtaken",
    "repeated",
    "groupUpdate",
    "pushCounted",
  ]);
  const bag = weights
    .filter(([name]) => !only || only.has(name))
    .filter(([name]) => !config.told || !untold.has(name))
    .filter(([name]) => !config.deferred || config.groupBy.length > 0 || !groupOnly.has(name))
    .map(([name, w]): [string, number] => [
      name,
      config.deferred && rereads.has(name) ? (config.told ? 2 : 0.5) : w,
    ]);
  const weight = bag.reduce((sum, [, w]) => sum + w, 0);
  const next = (): string => {
    let r = rand() * weight;
    for (const [name, w] of bag) if ((r -= w) < 0) return name;
    return bag[0]![0];
  };

  /** What the app and the user do that may change rows on screen; anything else must not. */
  const asks = new Set(
    "toggle toggleTwice expandAll collapseAll sort filter groupBy revalidate reset invalidate stopStart adapter retry detail lines linesTwice linesRetry linesInvalidate applyPending liveMode twoApplies undone lastGoes rangeFar restore groupOrder corrupt save".split(
      " ",
    ),
  );
  const scrolls = new Set("scroll jump end fling pushCounted overtaken repeated".split(" "));
  const quiet = async (): Promise<void> => {
    // A Shift-range may take 100 requests, twice.
    const asked = (): number =>
      log.filter(({ reason: r }) => !(r?.kind === "aux" && r.op === "resolve-range")).length;
    const before = asked();
    // A selection asks for its count 150 ms after the last answer.
    let idle = config.select ? 0 : 1;
    for (let i = 0; i < 60; i += 1) {
      const sent = log.length;
      const awaited = onTheWay > 0;
      await clock.run(400, always);
      // A browser never leaves its scroller past the end of the content.
      if (topRow() > Math.max(0, size() - VISIBLE)) {
        // Moving the scroller is not rest: what it asks for belongs to this round, not to the
        // "request at rest" check that follows.
        const { top } = grid.getScroll();
        scrollTo(size());
        scrolled = true;
        if (grid.getScroll().top !== top) continue;
      }
      // A patch that has just come is answered in the next round.
      if (onTheWay > 0 || (config.counted && awaited)) continue;
      if (sent === log.length && !log.some((r) => r.open) && !shared?.getMetrics().queued) {
        // The last read for live patches of a grouped view comes up to a second after them (ADR-0003).
        if (idle > (isGrouped() ? 2 : 0)) return;
        idle += 1;
      }
      if (asked() - before > 150) break;
    }
    fail(
      `still asking: ${log.length - before} requests, ${log.slice(-4).map(describe_).join("; ")}`,
    );
  };
  /** The sum over the selection, when it is said to be exact. */
  const sums = async (): Promise<string[]> => {
    const aggregations = [{ field: "v" as const, function: "sum" as const, as: "v" }];
    let summary: Awaited<ReturnType<typeof getSelectionSummary>> | undefined;
    void getSelectionSummary(grid, { aggregations }).then((answer) => (summary = answer));
    await clock.run(400, always);
    if (summary === undefined) return ["no summary"];
    if (!summary.ok) return config.counts ? [`summary: ${summary.error.message}`] : [];
    const { precision, byDimension, source } = summary.value;
    if (precision !== "exact") return config.counts ? [`sum ${precision}`] : [];
    const got = byDimension.reduce((sum, part) => sum + Number(part.value), 0);
    const want = oracle.selected(server, grid, viewNow()).reduce((sum, row) => sum + row.v, 0);
    return got === want ? [] : [`sum ${got} (${source}) said to be exact, is ${want}`];
  };
  /** New values of a field that no query here names, told as about this view or about another one. */
  const countRequests = async (): Promise<void> => {
    const asked = (): Req[] => log.filter((req) => req.reason?.kind !== "aux");
    const before = asked().length;
    const views = [undefined, [{ field: "n" as const, direction: "desc" as const }], undefined];
    for (const [i, sort] of views.entries()) {
      const view = viewNow();
      const row = i < 2 ? view[Math.min(view.length - 1, topRow() + i)] : server.rows[0];
      if (!row) return;
      news += 1;
      const next = { ...row, v: nextValue() };
      server.rows[server.rows.indexOf(row)] = next;
      const patches: LivePatch<Item>[] = [
        { kind: "cell-update", rowId: row.id, field: "v", value: next.v, previousValue: row.v },
      ];
      const query = sort && { range: { kind: "offset" as const, offset: 0, limit: 10 }, sort };
      for (const o of server.observers) o.onPatches?.(patches, query);
      await clock.run(500, always);
      const now = grid.getCellValue(row.id, "v");
      if (i < 2 && !config.deferred && now !== next.v)
        fail(`a value of ${row.id} did not arrive: ${String(now)}`);
    }
    const more = asked().slice(before);
    if (more.length > 0)
      fail(`a value cost ${more.length} requests: ${more.map(describe_).join("; ")}`);
  };
  const check = async (): Promise<void> => {
    calm = true;
    if (server.ignoresGroupBy) {
      await quiet(); // wrong answers are no reason to go on asking
      server.ignoresGroupBy = false;
    }
    if (failed) {
      if (rand() < 0.5) {
        await quiet();
        grid.retry();
        if (rand() < 0.5) await quiet();
      }
      await quiet();
      silent = true;
      failed = false;
    }
    if (config.counted && rand() < 0.5) scrollTo(size());
    if (config.deferred) {
      // Nothing is asked for: whatever still arrives waits.
      while (onTheWay > 0) await clock.run(50, always);
      await quiet();
      const waits = grid.getSnapshot().live!;
      if (waits.stale && rand() < 0.8) {
        trace.push(`${clock.t} settle:applyPending ${waits.reason} ${waits.pendingCount}`);
        shown = undefined;
        let result: Awaited<ReturnType<typeof grid.applyPending>> | undefined;
        void applyPending().then((r) => (result = r));
        await quiet();
        if (result?.ok !== true) fail(`applyPending: ${JSON.stringify(result)}`);
        // Answers of before the changes can still contradict each other, which marks it again.
        if (grid.getSnapshot().live!.stale) await grid.refresh();
      } else if (waits.stale) silent = true;
    }
    // Patches that are older than a silent change must not arrive after the refresh that makes up for
    // it: they would put the older value back, and no grid could tell.
    while (silent && onTheWay > 0) await clock.run(50, always);
    const refreshed = silent;
    if (silent) {
      const how = pick(["revalidate", "invalidate", "reset"] as const);
      trace.push(`${clock.t} settle:${how}`);
      shown = undefined;
      await ops[how]!();
      silent = false;
    } else trace.push(`${clock.t} settle`);
    frozen = undefined;
    await quiet();
    for (
      let i = 0;
      (i < 3 &&
        grid.getSnapshot().rows.some((r) => r.kind === "placeholder" && r.state === "error")) ||
      (i < 3 &&
        (grid.getSnapshot().queryState.kind === "error" ||
          ("blockError" in grid.getSnapshot().queryState &&
            (grid.getSnapshot().queryState as { blockError?: unknown }).blockError !== undefined)));
      i += 1
    ) {
      grid.retry();
      await quiet();
    }
    for (
      let i = 0;
      i < 3 && grid.getSnapshot().rows.some((r) => r.kind === "child" && r.status === "error");
      i += 1
    ) {
      await ops.linesRetry!();
      await quiet();
    }
    if (failed) {
      // A page that was cut short twice fails only now. Off screen it keeps its old rows, and its retry
      // is offered when it gets there (D-P3-27). It may not keep anything on screen from loading.
      const { rows } = grid.getSnapshot();
      if (rows.some((r) => r.kind === "placeholder" && r.state === "loading"))
        fail("rows that load for ever after a failure");
      failed = false;
      grid.refresh();
      await quiet();
    }
    let sent = log.length;
    await clock.run(3000, always);
    // The rest above can be shorter than the second after which the count is read.
    if (log.length === sent + 1 && !isGrouped() && isCountRead(log[sent]!, log, shifts)) {
      sent += 1;
      await clock.run(3000, always);
    }
    if (log.length !== sent) fail("a request at rest");
    const found = problems(server, grid, config, loose);
    if (config.select) {
      const wrong = oracle.problems(server, grid, viewNow());
      const { value, precision } = grid.getSelectionCount();
      trace.push(`${clock.t} selected ${value} ${precision}`);
      wrong.push(...(await sums()));
      const inView = new Set(viewNow());
      const groupBy = groupByNow();
      const want = server.rows.filter((r) => oracle.isSelected(r, groupBy, inView.has(r)));
      wrong.push(...(await outputProblems(grid, server, want)));
      // The view was read again and the server counts: nothing keeps the count from being exact.
      if (refreshed && config.counts && precision !== "exact") wrong.push(`count ${precision}`);
      // The number moves with the next gestures, before the server is asked again.
      for (let i = int(3); wrong.length === 0 && i > 0; i -= 1) {
        const name = pick(["tick", "tick", "tickMany", "tickGroup"]);
        await ops[name]!();
        const now = grid.getSelectionCount();
        trace.push(`${clock.t} ${name}, selected ${now.value} ${now.precision}`);
        wrong.push(...oracle.problems(server, grid, viewNow()));
      }
      if (wrong.length > 0) found.push(...wrong.slice(0, 4), `(${wrong.length})`);
    }
    if (found.length > 0) fail(found.join(" | "));
    const cap = (config.maxBlocks + 12) * config.blockSize;
    if (grid.getLoadedRowIds().length > cap)
      fail(`${grid.getLoadedRowIds().length} rows loaded, cap ${cap}`);
    if (config.counting && !isGrouped() && !config.lines && heard() && !failure)
      await countRequests();
    calm = !config.faults;
  };

  let done = 0;
  let lastQuery = queryText();
  await clock.run(int(200), always);
  for (; done < steps && !failure; done += 1) {
    const name = next();
    if (config.deferred) {
      // At rest: everything that is told has come, and waits.
      if (rand() < 0.4) {
        await quiet();
        compareScreen();
        compareList();
        shown = undefined;
      }
      const { live, queryState } = grid.getSnapshot();
      const idle = !log.some((r) => r.open) && !shared?.getMetrics().queued;
      const atRest = idle && clock.t - busyAt > 40 && onTheWay === 0 && clock.t - askedAt > 300;
      if (live!.mode !== "defer" || asks.has(name)) shown = undefined;
      else if (!shown && atRest && queryState.kind === "success") {
        shown = screen();
        scrolled = false;
        newerList = false;
      }
      if (asks.has(name)) frozen = undefined;
      if (asks.has(name) || scrolls.has(name)) askedAt = clock.t;
    }
    trace.push(`${clock.t} ${name} top=${topRow()}`);
    verbose?.push(
      `${clock.t} -- ${name} top=${topRow()} rows=${grid.getSnapshot().rows.length} ${grid.getSnapshot().queryState.kind} ${JSON.stringify(grid.getEffectiveFilter() ?? null)}`,
    );
    scrolled ||= scrolls.has(name);
    try {
      await ops[name]!();
    } catch (error) {
      fail(`threw in ${name}: ${String(error)}`);
    }
    if (asks.has(name) || scrolls.has(name)) askedAt = clock.t;
    if (config.select && !failure) {
      // What is said to be exact is, also between two requests: everything has been announced.
      const { value, precision } = grid.getSelectionCount();
      const selection = grid.getSelection();
      const describes = selection.base === "all" || selection.rules.size > 0;
      const waits = grid.getSnapshot().live?.stale === true; // it is about the list on screen then
      if (precision === "exact" && describes && !silent && onTheWay === 0 && !waits) {
        const inView = new Set(viewNow());
        const groupBy = groupByNow();
        const want = server.rows.filter((r) => oracle.isSelected(r, groupBy, inView.has(r))).length;
        if (value !== want) fail(`after ${name}: count ${value} said to be exact, is ${want}`);
      }
    }
    if (queryText() !== lastQuery) oracle.commit();
    lastQuery = queryText();
    await clock.run(rand() < 0.3 ? 0 : int(rand() < 0.5 ? 40 : 400), always);
    compareScreen();
    if (rand() < (config.deferred ? 0.06 : 0.15)) {
      await check();
      shown = undefined;
      askedAt = clock.t;
    }
  }
  if (!failure) await check();
  grid.destroy();
  return {
    ...(failure !== undefined ? { failure } : {}),
    steps: done,
    compared,
    requests: log.length,
    ranges,
    actions,
    trace: [...trace.slice(-24), `last: ${log.slice(-8).map(describe_).join("; ")}`],
  };
};

// ─── Single scenarios ─────────────────────────────────────────────────────────
/** A grid on given rows and a network of 100 ms; `net` can be changed between steps. */
export const open = async (
  rows: readonly Partial<Item>[],
  config: Partial<Config> = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => {
  const clock = new Clock();
  const server = new Server(prng(1));
  server.rows = rows.map((r, i) => ({
    id: `r${i}`,
    region: "R0",
    account: "A0",
    desk: null,
    n: i,
    v: 0,
    pos: i,
    ...r,
  }));
  const full: Config = {
    pagination: "offset",
    groupBy: [],
    count: "exact",
    native: true,
    inline: false,
    shared: false,
    blockSize: 10,
    maxBlocks: 40,
    rows: rows.length,
    regions: 1,
    accounts: 1,
    faults: false,
    ...config,
  };
  const net = {
    ms: 100,
    /** The answer is read when it is sent, not when the request arrives. */
    late: false,
    result: "ok" as "ok" | "error" | "reject" | "short",
    honours: true,
  };
  const log: Req[] = [];
  const connect = (to: Server, c: Partial<Config> = {}): Adapter<Item> =>
    adapterOn(
      to,
      { ...full, ...c },
      clock,
      {
        delay: () => net.ms,
        fate: () => net.result,
        lateRead: () => net.late,
        honoursAbort: () => net.honours,
      },
      log,
    );
  const grid = createGrid<Item>({
    adapter: connect(server),
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    prefetchRows: 20,
    overscanRows: 5,
    filterDebounceMs: 0,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      groupBy: full.groupBy.map((field) => ({ field: field as "region" })),
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    } as never,
    blockCache: { blockSize: full.blockSize, maxBlocks: full.maxBlocks },
    ...options,
  });
  await clock.run(1000);
  return {
    grid,
    clock,
    server,
    net,
    log,
    connect,
    config: full,
    problems: (): string[] => problems(server, grid, full),
    scroll: async (index: number): Promise<void> => {
      await clock.run(300);
      grid.setViewport({ scrollTop: index * ROW });
      await clock.run(1000);
    },
    shown: (): string[] => grid.getSnapshot().rows.map((r) => r.rowId),
  };
};
