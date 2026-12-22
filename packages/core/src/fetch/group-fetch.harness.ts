/** Test harness of grouped and shared fetch tests: rows by region and account, a network, a mounted grid. */
import { EMPTY_SELECTION_STATE } from "../selection/sel";
import type { Adapter, GetRowsResult, GroupChildrenRequest } from "../adapter/adapter";
import { err, gridError, type GridError } from "../adapter/errors";
import type { Query } from "../adapter/query";
import type { CreateGridOptions } from "../grid/grid-api";
import type { GridState } from "../grid/grid-state";
import type { Scheduler } from "../grid/scheduler";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, type FetchHarness } from "./fetch-determinism.harness";

export interface Row {
  id: string;
  region: string;
  account: string;
  n: number;
}

export const ROW_PX = 32;
export const LATENCY = 100;
export const columns = [
  { id: "region", field: "region", type: "string" },
  { id: "account", field: "account", type: "string" },
  { id: "n", field: "n", type: "number" },
] as const;

export const pad = (i: number): string => String(i).padStart(5, "0");
/** `groups` regions of `size` rows; every row of a region has its own account. */
export const makeRows = (groups: number, size: number | ((g: number) => number)): Row[] => {
  const rows: Row[] = [];
  for (let g = 0; g < groups; g += 1) {
    const count = typeof size === "number" ? size : size(g);
    for (let i = 0; i < count; i += 1) {
      rows.push({ id: `${g}-${i}`, region: `R${pad(g)}`, account: `A${pad(i)}`, n: i });
    }
  }
  return rows;
};
export const memory = (
  rows: readonly Row[],
  options: Partial<ConstructorParameters<typeof InMemoryAdapter<Row>>[0]> = {},
): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({ rows, columns: [...columns], getRowId: (r) => r.id, ...options });

export const regionId = (g: number): string => `group:region:string:"R${pad(g)}"`;
export const accountId = (g: number, a: number): string =>
  `${regionId(g)}|account:string:"A${pad(a)}"`;

export interface Gate {
  /** Fails a request instead of answering it. `path` is empty for the group list. */
  failWith?: ((path: readonly unknown[], query: Query<Row>) => GridError | undefined) | undefined;
  /** Throws from the adapter (a rejected promise). */
  rejects?: boolean;
  /** Answers after an abort too, as a server that ignores cancellation does. */
  ignoresAbort?: boolean;
}

/** A network of `LATENCY` ms on the harness clock around any adapter. */
export const overNetwork = (
  inner: Adapter<Row>,
  clock: () => Scheduler,
  gate: Gate,
): Adapter<Row> => {
  const send = (
    signal: AbortSignal | undefined,
    path: readonly unknown[],
    query: Query<Row>,
    answer: () => Promise<GetRowsResult<Row>>,
  ): Promise<GetRowsResult<Row>> =>
    new Promise((resolve, reject) => {
      const onAbort = (): void => {
        cancel();
        resolve(err(gridError("aborted", "aborted")));
      };
      const cancel = clock().scheduleAfter(LATENCY, () => {
        signal?.removeEventListener("abort", onAbort);
        if (gate.rejects) {
          reject(new Error("socket closed"));
          return;
        }
        const failure = gate.failWith?.(path, query);
        resolve(failure ? err(failure) : answer());
      });
      if (!gate.ignoresAbort) signal?.addEventListener("abort", onAbort, { once: true });
    });
  return {
    get capabilities() {
      return inner.capabilities;
    },
    columns: inner.columns,
    ...(inner.subscribe ? { subscribe: inner.subscribe.bind(inner) } : {}),
    getRows: (query, ctx) => send(ctx?.signal, [], query, () => inner.getRows(query)),
    ...(inner.getGroupChildren
      ? {
          getGroupChildren: ({ signal, ...req }: GroupChildrenRequest<Row>) =>
            send(signal, req.path, req.query, () => inner.getGroupChildren!(req)),
        }
      : {}),
  };
};

export const stateOf = (patch: Partial<GridState<Row>> = {}): GridState<Row> => ({
  version: 3,
  columns: { order: [], widths: {}, hidden: [], pinned: {} },
  sort: undefined,
  groupBy: [{ field: "region" }],
  expandedGroups: [],
  expandedDetail: [],
  selection: EMPTY_SELECTION_STATE,
  ...patch,
});

type Options = Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "getRowId">>;
export const mount = async (
  inner: Adapter<Row>,
  options: Options & { network?: Gate } = {},
): Promise<FetchHarness<Row>> => {
  const { network, ...grid } = options;
  let h: FetchHarness<Row> | undefined;
  h = createFetchHarness<Row>({
    adapter: network ? overNetwork(inner, () => h!.scheduler, network) : inner,
    getRowId: (r) => r.id,
    initialViewport: { containerHeight: ROW_PX * 20, rowHeight: ROW_PX },
    initialState: stateOf(),
    filterDebounceMs: 0,
    ...grid,
  });
  await answer(h);
  return h;
};
/** Lets every outstanding request (and what its answer reveals) complete. */
export const answer = async (h: FetchHarness<Row>, rounds = 4): Promise<void> => {
  await h.settle();
  for (let i = 0; i < rounds; i += 1) await h.advance(LATENCY);
};
/** A quiet jump (velocity 0). */
export const goTo = async (h: FetchHarness<Row>, index: number): Promise<void> => {
  h.scheduler.advance(200);
  h.grid.setViewport({ scrollTop: index * ROW_PX });
  await answer(h);
};
export const kinds = (h: FetchHarness<Row>): string[] =>
  h.grid.getSnapshot().rows.map((r) => r.kind);
export const ids = (h: FetchHarness<Row>): readonly string[] => h.grid.getSnapshot().rowIdByIndex;
export const ranges = (h: FetchHarness<Row>): string[] =>
  h.adapter.calls.map(({ query: { range } }) =>
    range.kind === "offset" ? `${range.offset}+${range.limit}` : `cursor+${range.limit}`,
  );
export const rowsOnly = (inner: Adapter<Row>): Adapter<Row> => ({
  capabilities: inner.capabilities,
  columns: inner.columns,
  getRows: (query, ctx) => inner.getRows(query, ctx),
});

export const show = (h: FetchHarness<Row>): string => ids(h).join(",");
/** An adapter whose data can be swapped without telling the grid. */
export const swappable = (rows: readonly Row[], options: Parameters<typeof memory>[1] = {}) => {
  let inner = memory(rows, options);
  const adapter: Adapter<Row> = {
    get capabilities() {
      return inner.capabilities;
    },
    columns: inner.columns,
    getRows: (query, ctx) => inner.getRows(query, ctx),
    getGroupChildren: (req) => inner.getGroupChildren(req),
  };
  return { adapter, set: (next: readonly Row[]) => void (inner = memory(next, options)) };
};
export const R = (id: string, g: number, n = 0): Row => ({
  id,
  region: `R${pad(g)}`,
  account: "A",
  n,
});
