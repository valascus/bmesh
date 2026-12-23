/** A grid with totals over a server on a clock of its own. Test-only: not exported from the package. */
import type { Adapter } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError } from "../adapter/errors";
import type { Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { Clock } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { PatchObserver } from "../live/patch";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { querySurface } from "../query/query-surface";
import { totals } from "./totals";
import type { TotalsState } from "./totals-model";

export interface Payment {
  readonly id: string;
  readonly account: string;
  readonly currency: string | null;
  readonly amount: string | null;
  readonly fee: string | null;
}

export const paymentColumns: readonly ColumnDef<Payment>[] = [
  { id: "id", field: "id", type: "string" },
  { id: "account", field: "account", type: "string" },
  { id: "currency", field: "currency", type: "string" },
  { id: "amount", field: "amount", type: "currency", currency: "GBP" },
  { id: "fee", field: "fee", type: "currency", currency: "GBP" },
];

export const payment = (id: string, over: Partial<Payment> = {}): Payment => ({
  id,
  account: "A",
  currency: "GBP",
  amount: "1.00",
  fee: "0.10",
  ...over,
});

export interface Sent {
  readonly query: Query<Payment>;
  readonly reason: FetchReason | undefined;
  readonly signal: AbortSignal | undefined;
  at?: number;
}
export const isTotals = ({ reason }: Sent): boolean =>
  reason?.kind === "aux" && reason.op === "totals";

export const ROWS_MS = 100;
export const TOTALS_MS = 200;

/** What the server computes: a filter on it reads the amount without naming it. */
export const sizeOf = ({ amount }: Payment): string =>
  Math.abs(Number(amount)) < 500 ? "small" : "big";

/** An `InMemoryAdapter` behind a slow line: its patches are those of the view, as an adapter promises. */
export class PaymentServer {
  sent: Sent[] = [];
  rowsMs = ROWS_MS;
  totalsMs = TOTALS_MS;
  failTotals = false;
  failRows = false;
  /** An adapter that answers although it was told to stop. */
  ignoresAbort = false;
  /** Leaves the sums out. */
  isSilent = false;
  /** Counts one row more in its totals than in its list. */
  miscounts = false;
  private isMuted = false;
  /** How late the next push is, in ms. */
  lag: () => number = () => 0;
  private lastPush = 0;
  /** Changes that the server has and the grid was not told of. */
  onTheWay = 0;
  private readonly inner: InMemoryAdapter<Payment>;
  private readonly observers = new Set<PatchObserver<Payment>>();
  constructor(
    readonly clock: Clock,
    public rows: readonly Payment[],
    capabilities: Partial<AdapterCapabilities> = {},
    readonly isLive = true,
  ) {
    this.inner = new InMemoryAdapter<Payment>({
      rows,
      columns: paymentColumns,
      getRowId: (row) => row.id,
      capabilities,
      computedColumns: computeColumns((_, row) => sizeOf(row)),
    });
  }

  adapter(): Adapter<Payment> {
    const { inner } = this;
    /** It reads when the request arrives. */
    const answer = (
      request: Sent,
      early: ReturnType<Adapter<Payment>["getRows"]>,
    ): ReturnType<Adapter<Payment>["getRows"]> => {
      this.sent.push(Object.assign(request, { at: this.clock.t }));
      const mine = isTotals(request);
      return new Promise((resolve) => {
        const cancel = this.clock.scheduleAfter(mine ? this.totalsMs : this.rowsMs, () => {
          if (mine ? this.failTotals : this.failRows) {
            resolve(err(gridError("network", "The server is down.")));
            return;
          }
          void early.then((result) => {
            if (this.isSilent && result.ok) delete result.value.aggregates;
            if (this.miscounts && mine && result.ok) result.value.totalCount! += 1;
            resolve(result);
          });
        });
        request.signal?.addEventListener("abort", () => {
          if (this.ignoresAbort) return;
          cancel();
          resolve(err(gridError("aborted", "aborted")));
        });
      });
    };
    return {
      capabilities: inner.capabilities,
      columns: paymentColumns,
      getRows: (query, ctx) =>
        answer(
          { query, reason: ctx?.reason, signal: ctx?.signal },
          inner.getRows(query, ctx?.reason ? { reason: ctx.reason } : {}),
        ),
      getGroupChildren: ({ query, path, range, reason, signal }) =>
        answer({ query, reason, signal }, inner.getGroupChildren({ query, path, range })),
      ...(this.isLive && {
        subscribe: (observer: PatchObserver<Payment>) => {
          this.observers.add(observer);
          const off = inner.subscribe({
            onPatches: (...push) => this.deliver(observer, () => observer.onPatches?.(...push)),
            onInvalidate: (why) => this.deliver(observer, () => observer.onInvalidate?.(why)),
          });
          return () => {
            this.observers.delete(observer);
            off();
          };
        },
      }),
    };
  }

  /** Pushes come in their order, each as late as `lag` says. */
  private deliver(observer: PatchObserver<Payment>, push: () => void): void {
    if (this.isMuted) return;
    const lag = Math.max(this.lag(), this.lastPush - this.clock.t);
    if (lag <= 0) return push();
    this.lastPush = this.clock.t + lag;
    this.onTheWay += 1;
    this.clock.scheduleAfter(lag, () => {
      this.onTheWay -= 1;
      if (this.observers.has(observer)) push();
    });
  }
  invalidate(): void {
    for (const own of this.observers) this.deliver(own, () => own.onInvalidate?.());
  }
  /** Rows changed that the view does not show. */
  pushNothing(): void {
    for (const own of this.observers) this.deliver(own, () => own.onPatches?.([]));
  }
  /** The user's own save: the grid hears it from the editor, and the server sends no echo. */
  save(rowId: string, value: string): void {
    const previousValue = this.rows.find((row) => row.id === rowId)!.amount;
    this.isMuted = true;
    this.set(rowId, { amount: value });
    this.isMuted = false;
    const patch = { kind: "cell-update", rowId, field: "amount", value, previousValue } as const;
    for (const observer of this.observers) observer.onPatches?.([{ ...patch, origin: "save" }]);
  }
  private write(rows: readonly Payment[]): void {
    this.rows = rows;
    this.inner.setData(rows);
  }
  set(id: string, over: Partial<Payment>): void {
    this.write(this.rows.map((row) => (row.id === id ? { ...row, ...over } : row)));
  }
  insert(row: Payment, index = 0): void {
    this.write([...this.rows.slice(0, index), row, ...this.rows.slice(index)]);
  }
  move(id: string, to: number): void {
    const row = this.rows.find((own) => own.id === id)!;
    const others = this.rows.filter((own) => own !== row);
    this.write([...others.slice(0, to), row, ...others.slice(to)]);
  }
  remove(id: string): void {
    this.write(this.rows.filter((row) => row.id !== id));
  }
}

export const openPayments = async (
  rows: readonly Payment[],
  o: {
    readonly capabilities?: Partial<AdapterCapabilities>;
    readonly isLive?: boolean;
    readonly grid?: Partial<CreateGridOptions<Payment>>;
  } = {},
) => {
  const clock = new Clock();
  const server = new PaymentServer(clock, rows, o.capabilities, o.isLive);
  const grid = createGrid<Payment>({
    adapter: server.adapter(),
    getRowId: (row) => row.id,
    scheduler: clock,
    initialViewport: { containerHeight: 320, rowHeight: 32 },
    querySurface: querySurface({ searchDebounceMs: 0 }),
    totals: totals({ columns: ["amount"], by: "currency" }),
    ...o.grid,
  });
  const state = (): TotalsState => grid.getSnapshot().totals!;
  const h = {
    clock,
    server,
    grid,
    state,
    /** `GBP 3.00,…` of a column, as the server sent them. */
    sums: (column = "amount"): string => {
      const value = state().values[column];
      return Array.isArray(value)
        ? value.map((entry) => `${entry.dimension} ${entry.value}`).join(",")
        : String(value);
    },
    /** The requests for totals since the last call. */
    asked: (): number => {
      const { length } = server.sent.filter(isTotals);
      server.sent = [];
      return length;
    },
    settle: (ms = 2_000) => {
      let steps = 0;
      return clock.run(ms, () => {
        if ((steps += 1) > 5_000) throw new Error("The grid never comes to rest.");
      });
    },
  };
  await h.settle();
  return h;
};
