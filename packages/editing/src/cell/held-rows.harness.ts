/**
 * Test-only: a server for the tests of held rows (DV-12-23), written apart from `cell.harness.ts`. It pages
 * by offset or cursor, can cap its pages, can count exactly, about, or not at all, and tells live patches as
 * the steps between two lists.
 */
import {
  createGrid,
  defaultInMemoryCapabilities,
  editSeamsOf,
  err,
  gridError,
  ok,
  type Adapter,
  type ColumnDef,
  type CreateGridOptions,
  type GetRowsResult,
  type GridApi,
  type LivePatch,
  type PatchObserver,
  type Query,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { createEditSession, type CreateEditSessionOptions } from "./cell-session";
import { createEditChannel } from "./edit-channel";

export interface Row {
  readonly id: string;
  readonly rank: string;
  readonly state: string;
  readonly note: string;
}
export interface ServerOptions {
  readonly rows?: number;
  readonly live?: boolean;
  readonly pagination?: "offset" | "cursor";
  readonly count?: "exact" | "approximate" | "none";
  /** Declared as `maxPageSize`. */
  readonly maxPageSize?: number;
  /** The server sends no more than this, and does not say so. */
  readonly cap?: number;
  /** An `offset` that is no multiple of this is refused. */
  readonly step?: number;
  /** The server's own name of the column `rank`. */
  readonly rankKey?: string;
  /** It can work out columns. */
  readonly computes?: boolean;
}
export interface Ask {
  readonly query: Query<Row>;
  readonly reason: string;
  readonly signal: AbortSignal | undefined;
  answer(): void;
}

export const HEIGHT = 20;
export const columns: readonly ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "Id" },
  { id: "rank", field: "rank", type: "currency", currency: "GBP", header: "Rank", editable: true },
  { id: "state", field: "state", type: "string", header: "State", editable: true },
  { id: "note", field: "note", type: "string", header: "Note", editable: true },
];
export const onlyOpen = {
  kind: "predicate",
  predicate: { field: "state", op: "eq", value: "open" },
} as never;

export const createServer = (options: ServerOptions = {}) => {
  const { live = false, pagination = "offset", count = "exact", cap = Infinity } = options;
  let rows: Row[] = Array.from({ length: options.rows ?? 120 }, (_, i) => ({
    id: `k${i}`,
    rank: `${i}.00`,
    state: "open",
    note: `note ${i}`,
  }));
  const observers = new Set<PatchObserver<Row>>();
  const asks: Ask[] = [];
  const log: { reason: string; offset: number; limit: number }[] = [];
  let asked: Query<Row> | undefined;
  const state = { isSlow: false, isDown: false };

  const list = (query: Query<Row> | undefined = asked): readonly Row[] => {
    let out = rows.slice();
    const filter = JSON.stringify(query?.filter ?? null);
    if (query?.filter?.kind === "id-in") {
      const { ids } = query.filter;
      out = out.filter(({ id }) => ids.includes(id));
    } else if (filter.includes('"open"')) out = out.filter((row) => row.state === "open");
    const [sort] = query?.sort ?? [];
    if (sort !== undefined) {
      const sign = sort.direction === "desc" ? -1 : 1;
      const of = (row: Row): number | string =>
        ["rank", options.rankKey].includes(sort.field)
          ? Number(row.rank)
          : row[sort.field as keyof Row];
      out.sort((a, b) => {
        const [x, y] = [of(a), of(b)];
        return sign * (x < y ? -1 : x > y ? 1 : 0) || Number(a.id.slice(1)) - Number(b.id.slice(1));
      });
    }
    return out;
  };
  const read = (query: Query<Row>): GetRowsResult<Row> => {
    if (state.isDown) return err(gridError("network", "down"));
    const all = list(query);
    const { range } = query;
    if (range.kind === "offset" && options.step && query.filter?.kind !== "id-in") {
      if (range.offset % options.step !== 0) {
        return err(gridError("adapter", `offset ${range.offset} is no page`));
      }
    }
    const after = range.kind === "cursor" ? range.cursor : undefined;
    const start =
      range.kind === "offset"
        ? range.offset
        : after === undefined
          ? 0
          : all.findIndex(({ id }) => id === after) + 1;
    const items = all.slice(start, start + Math.min(range.limit, cap));
    const isEnd = start + items.length >= all.length;
    return ok({
      kind: "flat",
      rows: items,
      // About: a few rows too many, as an estimate of a database is.
      ...(count === "none" ? {} : { totalCount: all.length + (count === "exact" ? 0 : 7) }),
      ...(range.kind === "cursor" && !isEnd ? { nextCursor: items.at(-1)!.id } : {}),
    });
  };
  const { rankKey } = options;
  const adapter: Adapter<Row> = {
    columns: columns.map((column) =>
      rankKey !== undefined && column.id === "rank" ? { ...column, serverKey: rankKey } : column,
    ),
    capabilities: {
      ...defaultInMemoryCapabilities(pagination),
      totalCount: count,
      liveUpdates: live,
      ...(options.computes ? { computedColumns: true } : {}),
      ...(options.maxPageSize ? { maxPageSize: options.maxPageSize } : {}),
    },
    getRows(query, ctx) {
      const reason = ctx?.reason;
      const kind = reason?.kind === "aux" ? `aux ${reason.op}` : String(reason?.kind);
      if (reason?.kind !== "aux") asked = query;
      const { range } = query;
      const offset = range.kind === "offset" ? range.offset : -1;
      log.push({ reason: kind, offset, limit: range.limit });
      if (!state.isSlow) return Promise.resolve(read(query));
      return new Promise((resolve) => {
        const ask: Ask = {
          query,
          reason: kind,
          signal: ctx?.signal,
          answer() {
            asks.splice(asks.indexOf(ask), 1);
            resolve(read(query));
          },
        };
        asks.push(ask);
      });
    },
    ...(live
      ? {
          subscribe(observer: PatchObserver<Row>) {
            observers.add(observer);
            return () => void observers.delete(observer);
          },
        }
      : {}),
  };
  const tell = (patches: readonly LivePatch<Row>[]): void => {
    if (patches.length > 0) for (const each of observers) each.onPatches?.(patches);
  };
  /** Changes one row, or adds or removes one, and tells what that is in the list asked last. */
  const change = (id: string, next: Partial<Row> | null): void => {
    const was = list();
    const before = rows.find((row) => row.id === id);
    if (next === null) rows = rows.filter((row) => row.id !== id);
    else if (before) rows = rows.map((row) => (row.id === id ? { ...row, ...next } : row));
    else rows = [...rows, { id, rank: "0", state: "open", note: "", ...next }];
    const is = list();
    const [from, to] = [was, is].map((all) => all.findIndex((row) => row.id === id)) as [
      number,
      number,
    ];
    const patches: LivePatch<Row>[] = [];
    if (from >= 0 && to < 0) {
      patches.push({ kind: "row-delete", rowId: id, row: was[from]!, index: from });
    } else if (from < 0 && to >= 0) {
      patches.push({ kind: "row-insert", rowId: id, row: is[to]!, index: to });
    } else if (from >= 0) {
      for (const [field, value] of Object.entries(next ?? {})) {
        const previousValue = before![field as keyof Row];
        patches.push({
          kind: "cell-update",
          rowId: id,
          field: field as "rank",
          value,
          previousValue,
        });
      }
      if (from !== to) patches.push({ kind: "row-move", rowId: id, fromIndex: from, toIndex: to });
    }
    tell(patches);
  };
  return {
    adapter,
    asks,
    log,
    state,
    list,
    change,
    all: () => rows,
    row: (id: string) => rows.find((r) => r.id === id),
  };
};
export type Server = ReturnType<typeof createServer>;

export interface Mounted {
  readonly api: GridApi<Row>;
  readonly server: Server;
  readonly session: ReturnType<typeof createEditSession<Row>>;
  readonly channel: ReturnType<typeof createEditChannel<Row>>;
  /** Saves on their way, by row. */
  readonly saves: Map<string, { ok(): void; fail(error?: unknown): void }>;
  /** Rows saved since they were last let go: they may be elsewhere. */
  readonly events: string[];
  settle(): Promise<void>;
  /** The second passes in which the grid reads the list for a live change once at most. */
  second(): Promise<void>;
  scroll(row: number): Promise<void>;
  /** Commits a value; the server has it and answers unless `isOut`. */
  save(id: string, column: keyof Row, value: string, isOut?: boolean): Promise<void>;
  open(id: string, column: keyof Row, text?: string): boolean;
  /** The rows in the viewport, `-` where one is loading. */
  screen(): string[];
  /** The same of the server's list. */
  wanted(): string[];
}

export const mountHeld = async (
  options: ServerOptions & {
    readonly grid?: Partial<CreateGridOptions<Row>>;
    readonly session?: Partial<CreateEditSessionOptions<Row>>;
    readonly block?: number;
    readonly prefetch?: number;
    readonly maxBlocks?: number;
    readonly shown?: number;
  } = {},
): Promise<Mounted> => {
  const shown = options.shown ?? 5;
  const server = createServer(options);
  const scheduler = createManualScheduler();
  const channel = createEditChannel<Row>();
  const api = createGrid<Row>({
    adapter: channel.connect(server.adapter),
    getRowId: ({ id }) => id,
    scheduler,
    locale: "en-GB",
    overscanRows: 0,
    prefetchRows: 0,
    maxRowsPerRequest: 2 * (options.block ?? 10),
    initialViewport: { containerHeight: shown * HEIGHT, rowHeight: HEIGHT },
    blockCache: {
      blockSize: options.block ?? 10,
      overscanRows: 1,
      prefetchBlocks: options.prefetch ?? 0,
      flingVelocity: 1e9,
      ...(options.maxBlocks ? { maxBlocks: options.maxBlocks } : {}),
    },
    ...options.grid,
  });
  const saves: Mounted["saves"] = new Map();
  const events: string[] = [];
  const session = createEditSession<Row>({
    ...options.session,
    api,
    channel,
    mode: "cell",
    onCellEdit: ({ rowId, columnId, value }) =>
      new Promise((resolve, reject) => {
        saves.set(rowId, {
          ok() {
            saves.delete(rowId);
            // It can have another id by now: then the save made nothing new.
            if (server.row(rowId)) server.change(rowId, { [columnId]: value } as Partial<Row>);
            resolve(server.row(rowId));
          },
          fail(error = new Error("lost")) {
            saves.delete(rowId);
            reject(error as Error);
          },
        });
      }),
  });
  session.onEvent((event) =>
    events.push(
      event.kind === "announce" ? event.message : `${event.kind} ${event.rowId}.${event.columnId}`,
    ),
  );
  session.attach();
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 30; i += 1) {
      scheduler.tick();
      await new Promise((resolve) => void setImmediate(resolve));
      if (scheduler.pendingFrameCount() === 0) return;
    }
  };
  await settle();
  api.setSort([{ field: "rank", direction: "asc" }]);
  await settle();
  server.log.length = 0;
  const mounted: Mounted = {
    api,
    server,
    session,
    channel,
    saves,
    events,
    settle,
    async second() {
      scheduler.advance(1_100);
      await settle();
    },
    async scroll(row) {
      api.setViewport({ scrollTop: row * HEIGHT });
      await settle();
    },
    open(id, column, text) {
      if (!editSeamsOf(api).activate(id, column, "dblclick")) return false;
      if (text !== undefined) session.setText(text);
      return true;
    },
    async save(id, column, value, isOut = false) {
      if (!mounted.open(id, column, value)) throw new Error(`cannot edit ${id}.${column}`);
      await session.commit("enter");
      if (!isOut) saves.get(id)!.ok();
      await settle();
    },
    screen() {
      const { rowIdByIndex, rowsStartIndex, viewport } = api.getSnapshot();
      const first = Math.floor(viewport.scrollTop / HEIGHT) - rowsStartIndex;
      return rowIdByIndex
        .slice(Math.max(0, first), Math.max(0, first + shown))
        .map((id) => (id.startsWith("root#") ? "-" : id));
    },
    wanted() {
      const first = Math.floor(api.getSnapshot().viewport.scrollTop / HEIGHT);
      // The query of the grid: after an undone sort that is not the one that was asked last.
      const { sort, filter } = api.getState();
      const query = { sort, filter, range: { kind: "offset", offset: 0, limit: 1 } } as Query<Row>;
      return server
        .list(query)
        .slice(first, first + shown)
        .map(({ id }) => id);
    },
  };
  return mounted;
};
