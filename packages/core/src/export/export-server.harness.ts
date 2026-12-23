/** For the tests of export and copy: a remote server whose rows a test changes between two answers. */
import type { Adapter } from "../adapter/adapter";
import type { ColumnDef } from "../columns/column-def";
import { err, gridError } from "../adapter/errors";
import type { Query } from "../adapter/query";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { Patch, PatchObserver } from "../live/patch";
import { scopedSelection } from "../selection/selection-store";
import { createManualScheduler } from "../testing/manual-scheduler";
import { blockExport } from "./block-export";

export interface Item {
  id: string;
  payee: string;
  /** A decimal string. */
  amount: string;
  ccy: string;
  status: string;
  booked: string;
}
export const CCYS = ["GBP", "EUR", "USD"];
export const itemsOf = (count: number): Item[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    payee: `Payee ${i}`,
    amount: `${i % 2 ? "-" : ""}${1000 + i}.${String(i % 100).padStart(2, "0")}`,
    ccy: CCYS[i % 3]!,
    status: i % 5 === 0 ? "open" : "closed",
    booked: `2026-01-${String(1 + (i % 28)).padStart(2, "0")}`,
  }));
export const itemColumns: ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string", header: "Reference" },
  { id: "payee", field: "payee", type: "string", header: "Payee" },
  { id: "amount", field: "amount", type: "currency", header: "Amount" },
  { id: "ccy", field: "ccy", type: "string", header: "Currency" },
  { id: "status", field: "status", type: "enum", values: ["open", "closed"], header: "Status" },
  { id: "booked", field: "booked", type: "date", header: "Booked" },
  { id: "actions", type: "actions", actions: [] },
];

export interface ServerOptions {
  readonly columns?: ColumnDef<Item>[];
  readonly pagination?: "offset" | "cursor";
  readonly capabilities?: Partial<Adapter<Item>["capabilities"]>;
  /** Runs right after the server read the answer to the n-th auxiliary request (from 1), and before it is given. */
  readonly afterRead?: (request: number, op: string) => void | Promise<void>;
  /** Fails this auxiliary request. */
  readonly failAt?: number;
}

export const exportServer = (rows: readonly Item[], options: ServerOptions = {}) => {
  let current = [...rows];
  const { columns = itemColumns, pagination = "offset" } = options;
  const inner = new InMemoryAdapter<Item>({ rows, columns, getRowId: (r) => r.id, pagination });
  const observers = new Set<PatchObserver<Item>>();
  /** The auxiliary requests, in order. */
  const requests: { op: string; query: Query<Item>; signal: AbortSignal | undefined }[] = [];
  const adapter: Adapter<Item> = {
    capabilities: {
      ...inner.capabilities,
      exportFormats: [],
      exportSelectionFilter: false,
      ...options.capabilities,
    },
    columns: inner.columns,
    async getRows(query, ctx) {
      const { reason, signal } = ctx ?? {};
      const answer = await inner.getRows(query, ctx);
      if (reason?.kind !== "aux") return answer;
      const count = requests.push({ op: reason.op, query, signal });
      await options.afterRead?.(count, reason.op);
      return count === options.failAt ? err(gridError("network", "The server is gone.")) : answer;
    },
    subscribe(observer) {
      observers.add(observer);
      return () => void observers.delete(observer);
    },
  };
  const tell = (patches: readonly Patch<Item>[]) => {
    for (const observer of [...observers]) observer.onPatches?.(patches);
  };
  const set = (next: Item[]) => {
    current = next;
    inner.setData(next);
  };
  return {
    adapter,
    inner,
    requests,
    rows: () => current,
    /** Without a word. */
    set,
    tell,
    /** A value, as a live patch. */
    update(id: string, field: keyof Item & string, value: string) {
      const previousValue = current.find((row) => row.id === id)?.[field];
      set(current.map((row) => (row.id === id ? { ...row, [field]: value } : row)));
      tell([{ kind: "cell-update", rowId: id, field, value, previousValue }]);
    },
  };
};
export type ExportServer = ReturnType<typeof exportServer>;

export const gridOn = async (
  server: { readonly adapter: Adapter<Item> },
  options: Partial<CreateGridOptions<Item>> = {},
  blockSize = 100,
) => {
  const scheduler = createManualScheduler();
  const grid = createGrid<Item>({
    adapter: server.adapter,
    getRowId: (r) => r.id,
    scheduler,
    selection: scopedSelection(),
    exporter: blockExport({ blockSize }),
    ...options,
  });
  const drain = async (rounds = 6): Promise<void> => {
    for (let i = 0; i < rounds; i += 1) {
      scheduler.advance(50);
      scheduler.tick();
      for (let j = 0; j < 12; j += 1) await Promise.resolve();
    }
  };
  await drain();
  return { grid, drain, scheduler };
};

/** Reads a CSV file as a sheet does. */
export const parseCsv = (text: string, delimiter = ","): string[][] => {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter || c === "\r") {
      rows.at(-1)!.push(cell);
      cell = "";
      if (c === "\r") {
        rows.push([]);
        i += 1;
      }
    } else cell += c;
  }
  rows.at(-1)!.push(cell);
  return rows;
};
