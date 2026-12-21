import { InMemoryAdapter, type Adapter, type GetRowsResult, type PatchObserver } from "@bmesh/core";

export interface TestRow {
  id: string;
  amount: number;
}

export const testRows: TestRow[] = Array.from({ length: 50 }, (_, i) => ({
  id: String(i),
  amount: i,
}));

export const testGetRowId = (row: TestRow): string => row.id;

export interface AdapterStats {
  requests: number;
  aborted: number;
  subscribes: number;
  unsubscribes: number;
  observers: number;
}

/** InMemory-backed adapter that counts requests, aborts and live (un)subscribes. */
export const makeCountingAdapter = (
  opts: { hang?: boolean } = {},
): { adapter: Adapter<TestRow>; stats: AdapterStats } => {
  const inner = new InMemoryAdapter<TestRow>({
    rows: testRows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: testGetRowId,
  });
  const stats: AdapterStats = {
    requests: 0,
    aborted: 0,
    subscribes: 0,
    unsubscribes: 0,
    observers: 0,
  };
  const adapter: Adapter<TestRow> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows(query, ctx) {
      stats.requests += 1;
      ctx?.signal?.addEventListener("abort", () => {
        stats.aborted += 1;
      });
      if (opts.hang) return new Promise<GetRowsResult<TestRow>>(() => undefined);
      return inner.getRows(query, ctx);
    },
    subscribe(_observer: PatchObserver<TestRow>) {
      stats.subscribes += 1;
      stats.observers += 1;
      return () => {
        stats.unsubscribes += 1;
        stats.observers -= 1;
      };
    },
  };
  return { adapter, stats };
};

/** Let frames (rAF/setTimeout fallbacks), microtasks and adapter promises run. */
export const settleReal = async (ms = 40): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};
