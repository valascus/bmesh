/** The grid of the view tests, with what it published, and a seeded generator. Test only. */
import { afterEach, vi } from "vitest";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ComputedColumnRequest, FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import {
  createFetchHarness,
  describeReason,
  type FetchHarness,
} from "../fetch/fetch-determinism.harness";
import { Operator } from "../filtering/operators";
import type { CreateGridOptions } from "../grid/grid-api";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { querySurface, type QuerySurfaceOptions } from "../query/query-surface";
import { scopedSelection } from "../selection/selection-store";
import { type AppliedView, type ViewState, type ViewStateChange } from "./view-state";
import { viewState, type ViewStateOptions } from "./view-state-controller";

export interface Row {
  id: string;
  name: string;
  /** Shown by the column `state`: its id is not its field. */
  status: string;
  amount: number;
  due: string;
  done: boolean;
}

export const rows: readonly Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: `r${i}`,
  name: `Name ${i}`,
  status: i % 3 === 0 ? "open" : "done",
  amount: i * 10,
  due: `2026-12-${String(i + 1).padStart(2, "0")}`,
  done: i % 2 === 0,
}));

export const schema: readonly ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string", header: "Name" },
  { id: "state", field: "status", type: "enum", values: ["open", "done"] },
  { id: "amount", field: "amount", type: "number" },
  { id: "due", field: "due", type: "date" },
  { id: "done", field: "done", type: "boolean" },
];
export const marker: ColumnDef<Row> = {
  id: "marker",
  type: "custom",
  system: true,
  valueGetter: () => "",
} as ColumnDef<Row>;

export type Setup = Partial<
  Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "querySurface">
> & {
  columnDefs?: readonly ColumnDef<Row>[];
  surface?: QuerySurfaceOptions<Row> | false;
  view?: ViewStateOptions;
  capabilities?: Partial<AdapterCapabilities>;
};

export interface Harness extends FetchHarness<Row> {
  readonly source: InMemoryAdapter<Row>;
  /** Publications, `viewApplied` events and view changes since the last `reset`. */
  readonly seen: { publications: number; applied: AppliedView[]; changes: ViewStateChange[] };
  reset(): void;
  reasons(): readonly string[];
}

const open: Harness[] = [];
export const setup = async ({
  columnDefs = schema,
  surface = {},
  view,
  capabilities,
  ...options
}: Setup = {}): Promise<Harness> => {
  const source = new InMemoryAdapter<Row>({
    rows,
    columns: columnDefs,
    getRowId: (r) => r.id,
    computedColumns: computeColumns((column: ComputedColumnRequest, row: Row) =>
      column.id === "twice"
        ? row.amount * Number(/\d+/.exec(column.expression)?.[0] ?? 1)
        : row.name.toUpperCase(),
    ),
  });
  const base = createFetchHarness<Row>({
    adapter: capabilities
      ? {
          capabilities: { ...source.capabilities, ...capabilities },
          columns: source.columns,
          getRows: (query, ctx) => source.getRows(query, ctx),
        }
      : source,
    getRowId: (r) => r.id,
    selection: scopedSelection(),
    viewState: viewState(view),
    ...(surface && { querySurface: querySurface(surface) }),
    ...options,
  });
  const seen: Harness["seen"] = { publications: 0, applied: [], changes: [] };
  const h: Harness = {
    ...base,
    source,
    seen,
    reset() {
      base.adapter.resetCalls();
      Object.assign(seen, { publications: 0, applied: [], changes: [] });
    },
    reasons: () => base.adapter.calls.map((c) => describeReason(c.reason)),
  };
  h.grid.subscribe(() => (seen.publications += 1));
  h.grid.events.viewApplied!.subscribe((event) => seen.applied.push(event));
  h.grid.subscribeViewState((_, change) => seen.changes.push(change));
  await h.settle();
  h.reset();
  open.push(h);
  return h;
};
afterEach(() => {
  for (const h of open.splice(0)) h.destroy();
  vi.restoreAllMocks();
});

export const eq = (field: string, value: unknown): FilterExpr<unknown> => ({
  kind: "predicate",
  predicate: { field: field as never, op: Operator.Eq, value },
});
export const twice = { id: "twice", expression: "amount * 2", dataType: "number" } as const;

export type ViewPatch = Omit<Partial<ViewState>, "columns"> & {
  columns?: Partial<ViewState["columns"]>;
};
export const changed = (h: Harness, { columns, ...patch }: ViewPatch): ViewState => {
  const view = h.grid.getViewState()!;
  return { ...view, ...patch, columns: { ...view.columns, ...columns } };
};
export const applied = (h: Harness, view: unknown): AppliedView => {
  const result = h.grid.applyViewState(view);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
/** A small seeded generator (mulberry32). */
export const random = (seed: number) => {
  let a = seed;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const one = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const some = <T>(list: readonly T[]): T[] =>
    list.filter(() => next() < 0.4).sort(() => next() - 0.5);
  return { next, one, some };
};
