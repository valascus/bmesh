/** For the tests of the selection: a grid on a server that a test changes, patches and holds back. */
import type { Adapter } from "../adapter/adapter";
import type { FilterExpr } from "../adapter/query";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import { encodePathKey } from "../group-tree/path-key";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { Patch, PatchObserver } from "../live/patch";
import { createManualScheduler } from "../testing/manual-scheduler";
import { scopedSelection } from "./selection-store";

export interface Row {
  id: string;
  amount: string;
  ccy: string;
  side: string;
}
const CCYS = ["GBP", "EUR", "USD", "JPY"];
export const makeRows = (n = 400): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `r${i}`,
    amount: `${i}.10`,
    ccy: CCYS[i % 4]!,
    side: i % 2 === 0 ? "bank" : "ledger",
  }));
export const eq = (field: keyof Row & string, value: unknown): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field, op: "eq", value },
});
export const byCcy = [{ field: "ccy" as const }];
export const ccyKey = (value: string) => encodePathKey([{ field: "ccy", value }]);

/** An in-memory server whose rows a test changes, and whose answers a test can hold back. */
const server = (rows: Row[]) => {
  let current = rows;
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: (["id", "amount", "ccy", "side"] as const).map((id) => ({
      id,
      field: id,
      type: "string" as const,
    })),
    getRowId: (r) => r.id,
  });
  const observers: PatchObserver<Row>[] = [];
  const log: string[] = [];
  let held: { op: string; release: () => void }[] = [];
  const holding = new Set<string>();
  /** Reads now and, when held, answers later. */
  const pass = async <T>(op: string, answer: Promise<T>): Promise<T> => {
    log.push(op);
    const value = await answer;
    if (holding.has(op)) {
      await new Promise<void>((release) => void held.push({ op, release }));
    }
    return value;
  };
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows: (q, ctx) =>
      pass(ctx?.reason?.kind === "aux" ? ctx.reason.op : "rows", inner.getRows(q, ctx)),
    exportRows: (r, ctx) => inner.exportRows(r, ctx),
    countSelection: (r) => pass("count-selection", inner.countSelection(r)),
    getRowIds: (r) => pass("resolve-range", inner.getRowIds(r)),
    summariseSelection: (r) => pass("selection-summary", inner.summariseSelection(r)),
    matches: (r) => pass("matches", inner.matches(r)),
    subscribe: (o) => {
      observers.push(o);
      return () => void observers.splice(observers.indexOf(o), 1);
    },
  };
  return {
    adapter,
    inner,
    log,
    hold: (op: string) => void holding.add(op),
    release: (op: string) => {
      holding.delete(op);
      const now = held.filter((h) => h.op === op);
      held = held.filter((h) => h.op !== op);
      for (const h of now) h.release();
    },
    patch: (p: Patch<Row>) => observers.slice().forEach((o) => o.onPatches?.([p])),
    invalidate: () => observers.slice().forEach((o) => o.onInvalidate?.("test")),
    /** Replaces the rows on the server; no patch is sent. */
    set: (next: Row[]) => {
      current = next;
      inner.setData(next);
    },
    rows: () => current,
    /** Changes a row on the server; no patch is sent. */
    change: (id: string, values: Partial<Row>) => {
      current = current.map((r) => (r.id === id ? { ...r, ...values } : r));
      inner.setData(current);
    },
  };
};

/** A grid on that server; `tweak` changes what the grid sees of it. */
export const setup = (
  options: Partial<CreateGridOptions<Row>> = {},
  tweak: (a: Adapter<Row>) => Adapter<Row> = (a) => a,
  rows = makeRows(),
) => {
  const scheduler = createManualScheduler();
  const s = server(rows);
  const grid = createGrid<Row>({
    adapter: tweak(s.adapter),
    getRowId: (r) => r.id,
    scheduler,
    maxRowsPerRequest: 100,
    selection: scopedSelection(),
    ...options,
  });
  const drain = async (rounds = 10): Promise<void> => {
    for (let i = 0; i < rounds; i += 1) {
      scheduler.advance(50);
      scheduler.tick();
      for (let j = 0; j < 12; j += 1) await Promise.resolve();
    }
  };
  return { ...s, grid, drain, scheduler };
};
export const groupId = (grid: GridApi<Row>, key: string): string => {
  const row = grid.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === key);
  if (!row) throw new Error(`no group ${key}`);
  return row.rowId;
};
export const ids = (grid: GridApi<Row>): string[] => [...grid.getSelection().include.keys()];
