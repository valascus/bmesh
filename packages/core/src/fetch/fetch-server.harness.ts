/**
 * A mutable server for the P3 review tests. Test-only: not exported from the package.
 *
 * Replies run on the harness clock, so request counts and landing order are exact. `rows` can be
 * replaced at any time (server-side inserts, deletes, growth); `emit` pushes live patches.
 */
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, type GridError } from "../adapter/errors";
import type { Range } from "../adapter/query";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { Patch, PatchObserver } from "../live/patch";
import { createFetchHarness, type FetchHarness } from "./fetch-determinism.harness";

export interface ServerRow {
  id: string;
  n: number;
}

export const ROW_PX = 32;
export const LATENCY = 100;
export const makeRows = (count: number): ServerRow[] =>
  Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i }));

export interface TestServer {
  rows: ServerRow[];
  /** Reply delay per request (default `LATENCY`). */
  latency?: ((range: Range) => number) | undefined;
  /** How long the adapter takes to answer an abort (default: at once). */
  abortDelay?: number | undefined;
  failWith?: ((range: Range) => GridError | undefined) | undefined;
  /** Reject the promise instead of resolving an error result. */
  rejectWith?: unknown;
  /** The rows a reply carries: as of the request (default: as of the reply). */
  readAt?: "request" | "reply" | undefined;
  capabilities?: Partial<AdapterCapabilities>;
  /** `false`: no live changes, the adapter has no `subscribe`. */
  isLive?: boolean;
  emit(patches: readonly Patch<ServerRow>[]): void;
}

export const createTestServer = (
  rows: ServerRow[],
  o: Partial<Omit<TestServer, "rows" | "emit">> = {},
): TestServer & { adapter(h: () => FetchHarness<ServerRow>): Adapter<ServerRow> } => {
  const observers = new Set<PatchObserver<ServerRow>>();
  const memory = (r: readonly ServerRow[]) =>
    new InMemoryAdapter<ServerRow>({
      rows: [...r],
      columns: [{ id: "n", field: "n", type: "number" }],
      getRowId: (row) => row.id,
    });
  const server: TestServer & {
    adapter(h: () => FetchHarness<ServerRow>): Adapter<ServerRow>;
  } = {
    rows,
    ...o,
    emit(patches) {
      for (const observer of observers) observer.onPatches?.(patches);
    },
    adapter(h) {
      const shape = memory([]);
      return {
        capabilities: { ...shape.capabilities, ...server.capabilities },
        columns: shape.columns,
        ...(server.isLive === false
          ? {}
          : {
              subscribe(observer: PatchObserver<ServerRow>) {
                observers.add(observer);
                return () => observers.delete(observer);
              },
            }),
        getRows(query, ctx): Promise<GetRowsResult<ServerRow>> {
          const atRequest = server.rows;
          return new Promise((resolve, reject) => {
            const clock = h().scheduler;
            const signal = ctx?.signal;
            const onAbort = (): void => {
              cancel();
              const answer = () => resolve(err(gridError("aborted", "aborted")));
              if (server.abortDelay === undefined) answer();
              else clock.scheduleAfter(server.abortDelay, answer);
            };
            const cancel = clock.scheduleAfter(server.latency?.(query.range) ?? LATENCY, () => {
              signal?.removeEventListener("abort", onAbort);
              if (server.rejectWith !== undefined) {
                reject(server.rejectWith);
                return;
              }
              const failure = server.failWith?.(query.range);
              if (failure) {
                resolve(err(failure));
                return;
              }
              const source = server.readAt === "request" ? atRequest : server.rows;
              resolve(memory(source).getRows(query, {}));
            });
            signal?.addEventListener("abort", onAbort, { once: true });
          });
        },
      };
    },
  };
  return server;
};

export const mountServer = async (
  server: ReturnType<typeof createTestServer>,
  grid: Partial<Omit<CreateGridOptions<ServerRow>, "adapter" | "scheduler" | "getRowId">> = {},
): Promise<FetchHarness<ServerRow>> => {
  let h: FetchHarness<ServerRow> | undefined;
  h = createFetchHarness<ServerRow>({
    adapter: server.adapter(() => h!),
    getRowId: (r) => r.id,
    initialViewport: { containerHeight: ROW_PX * 20, rowHeight: ROW_PX },
    ...grid,
  });
  await h.settle();
  await h.advance(LATENCY);
  return h;
};

/** A quiet jump (velocity 0) to `row`; the replies are not awaited. */
export const jumpTo = async (h: FetchHarness<ServerRow>, row: number): Promise<void> => {
  h.scheduler.advance(200);
  h.grid.setViewport({ scrollTop: row * ROW_PX });
  await h.settle();
};
/** A quiet jump to `row`, then the replies. */
export const goTo = async (h: FetchHarness<ServerRow>, row: number): Promise<void> => {
  await jumpTo(h, row);
  await h.advance(LATENCY);
};

export const offsetsOf = (h: FetchHarness<ServerRow>): number[] =>
  h.adapter.calls.map((c) => (c.query.range.kind === "offset" ? c.query.range.offset : -1));

/** Row ids the published window shows, by absolute index (holes are `undefined`). */
export const shownIds = (h: FetchHarness<ServerRow>): Map<number, string> => {
  const snap = h.grid.getSnapshot();
  const out = new Map<number, string>();
  snap.rows.forEach((row, i) => {
    if (row.kind === "data") out.set(snap.rowsStartIndex + i, row.rowId);
  });
  return out;
};

/** Ids of the rows inside the viewport (no overscan); `undefined` marks a blank row. */
export const visibleIds = (h: FetchHarness<ServerRow>): (string | undefined)[] => {
  const { viewport, totalCount } = h.grid.getSnapshot();
  const shown = shownIds(h);
  const first = Math.floor(viewport.scrollTop / viewport.rowHeight);
  const last = Math.min(
    (totalCount ?? 0) - 1,
    Math.ceil((viewport.scrollTop + viewport.containerHeight) / viewport.rowHeight) - 1,
  );
  const out: (string | undefined)[] = [];
  for (let i = first; i <= last; i += 1) out.push(shown.get(i));
  return out;
};
