/** Review of P8-a: each test fails on land/p8-a at 2026-12-23 and says what should happen. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ComputedColumnRequest, FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import {
  createFetchHarness,
  describeReason,
  type FetchHarness,
} from "../fetch/fetch-determinism.harness";
import { Operator } from "../filtering/operators";
import { computeColumnLayout } from "../grid/column-layout";
import type { CreateGridOptions } from "../grid/grid-api";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { querySurface, type QuerySurfaceOptions } from "../query/query-surface";
import { Sel } from "../selection/sel";
import { scopedSelection } from "../selection/selection-store";
import { type AppliedView, type ViewState, type ViewStateChange } from "./view-state";
import { viewState, type ViewStateOptions } from "./view-state-controller";

vi.mock("../grid/column-layout", async (load) => {
  const real = await load<{ computeColumnLayout: typeof computeColumnLayout }>();
  return { ...real, computeColumnLayout: vi.fn(real.computeColumnLayout) };
});

interface Row {
  id: string;
  name: string;
  /** Shown by the column `state`: its id is not its field. */
  status: string;
  amount: number;
  due: string;
  done: boolean;
}

const rows: readonly Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: `r${i}`,
  name: `Name ${i}`,
  status: i % 3 === 0 ? "open" : "done",
  amount: i * 10,
  due: `2026-12-${String(i + 1).padStart(2, "0")}`,
  done: i % 2 === 0,
}));

const schema: readonly ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string", header: "Name" },
  { id: "state", field: "status", type: "enum", values: ["open", "done"] },
  { id: "amount", field: "amount", type: "number" },
  { id: "due", field: "due", type: "date" },
  { id: "done", field: "done", type: "boolean" },
];

type Setup = Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "querySurface">> & {
  columnDefs?: readonly ColumnDef<Row>[];
  surface?: QuerySurfaceOptions<Row> | false;
  view?: ViewStateOptions;
  capabilities?: Partial<AdapterCapabilities>;
};

interface Harness extends FetchHarness<Row> {
  readonly source: InMemoryAdapter<Row>;
  /** Publications, `viewApplied` events and view changes since the last `reset`. */
  readonly seen: { publications: number; applied: AppliedView[]; changes: ViewStateChange[] };
  reset(): void;
  reasons(): readonly string[];
}

const open: Harness[] = [];
const setup = async ({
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
      column.id === "twice" ? row.amount * 2 : row.name.toUpperCase(),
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

const eq = (field: string, value: unknown): FilterExpr<unknown> => ({
  kind: "predicate",
  predicate: { field: field as never, op: Operator.Eq, value },
});
const twice = { id: "twice", expression: "amount * 2", dataType: "number" } as const;

type ViewPatch = Omit<Partial<ViewState>, "columns"> & { columns?: Partial<ViewState["columns"]> };
const changed = (h: Harness, { columns, ...patch }: ViewPatch): ViewState => {
  const view = h.grid.getViewState();
  return { ...view, ...patch, columns: { ...view.columns, ...columns } };
};
const applied = (h: Harness, view: unknown): AppliedView => {
  const result = h.grid.applyViewState(view);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const upper = { id: "upper", expression: "UPPER(name)", dataType: "string" } as const;
const bigint = { $bmeshBigInt: "10" };

describe("review P8-a: the rows", () => {
  it("R1 select-all does not survive a view that computes the filtered column otherwise", async () => {
    const run = async (redefine: (h: Harness) => void) => {
      const h = await setup({ surface: { computedColumns: [twice] } });
      h.grid.setColumnFilter("twice", { op: "gte", value: 100 });
      await h.settle();
      h.grid.setSelection(Sel.selectAll(h.grid.getSelection()));
      redefine(h);
      await h.settle();
      return h.grid.getSelection().base;
    };
    const other = { ...twice, expression: "amount * 3" };
    const bySetter = await run((h) => h.grid.setComputedColumns([other]));
    const byView = await run((h) => applied(h, changed(h, { computedColumns: [other] })));
    expect(bySetter).toBe("none");
    expect(byView).toBe(bySetter);
  });

  it.each([
    [
      "the filters of a GridState under version 1",
      { version: 1, columnFilters: { amount: { op: "gte", value: 50 } } },
    ],
    ["the filter of a GridState under version 0", { version: 0, filter: eq("status", "open") }],
  ])("R2 a filter under a key that no view has is reported: %s", async (_, view) => {
    const h = await setup();
    const { dropped } = applied(h, { columns: h.grid.getViewState().columns, ...view });
    expect(dropped.some((d) => d.widensResult)).toBe(true);
  });

  it.each([
    ["amount", { op: "gte", value: "1,000" }],
    ["amount", { op: "between", value: ["a", "b"] }],
    ["due", { op: "gte", value: 5 }],
  ] as const)(
    "R3 a value that its column cannot compare (%s %j) shows every row: reported",
    async (id, model) => {
      const h = await setup();
      const { dropped } = applied(h, changed(h, { filters: { [id]: model } }));
      await h.settle();
      const isWhole = h.grid.getLoadedRows().length === rows.length;
      expect([isWhole, dropped.some((d) => d.widensResult)]).not.toEqual([true, false]);
    },
  );

  it("R4 a view leaves a quick slot with persist: false alone", async () => {
    const h = await setup();
    const own = eq("status", "open") as FilterExpr<Row>;
    h.grid.setFilterSlot("quick:mine", own, { persist: false });
    applied(h, changed(h, { filterSlots: { "quick:mine": eq("status", "done") } }));
    expect(h.grid.getFilterSlots()).toEqual({ "quick:mine": own });
  });

  it("R5 a refused setFilterSlot does not take the slot out of the views", async () => {
    const h = await setup();
    h.grid.setFilterSlot("quick:a", eq("status", "open") as FilterExpr<Row>);
    const refused = h.grid.setFilterSlot("quick:a", eq("nope", 1) as FilterExpr<Row>, {
      persist: false,
    });
    expect(refused.ok).toBe(false);
    h.grid.setSort([{ field: "amount", direction: "asc" }]);
    expect(Object.keys(h.grid.getViewState().filterSlots ?? {})).toEqual(["quick:a"]);
  });
});

describe("review P8-a: one step, and no throw", () => {
  it.each([
    ["a bigint", { filters: { amount: { op: "gte", value: bigint } } }],
    [
      "a data type that does not exist",
      {
        computedColumns: [{ ...upper, dataType: "bogus" }],
        filters: { upper: { op: "eq", value: "x" } },
      },
    ],
  ])("R6 text with %s is refused or reported, and nothing is half applied", async (_, patch) => {
    const h = await setup();
    const before = h.grid.getViewState();
    const text = JSON.stringify({
      ...before,
      columns: { ...before.columns, hidden: ["name"] },
      ...patch,
    });
    let error: unknown;
    try {
      h.grid.applyViewState(text);
    } catch (cause) {
      error = cause;
    }
    const after = h.grid.getViewState();
    expect.soft(error).toBeUndefined();
    // Either all of it, with its event, or nothing.
    if (h.seen.applied.length === 0) expect(after).toEqual(before);
  });

  it("R7 a view decides the layout of a computed column that an earlier view had", async () => {
    const h = await setup();
    const base = h.grid.getViewState();
    const withTwice = (columns: Partial<ViewState["columns"]>): ViewState => ({
      ...base,
      columns: { ...base.columns, order: [...base.columns.order, "twice"], ...columns },
      computedColumns: [twice],
    });
    applied(h, withTwice({ hidden: ["twice"], widths: { twice: 333 }, pinned: { twice: "end" } }));
    applied(h, base);
    const wanted = withTwice({});
    const result = applied(h, wanted);
    expect(result.dropped).toEqual([]);
    expect(result.applied.columns).toEqual(wanted.columns); // hidden, 333 px and pinned
  });

  it("R8 a column whose id is the field of another one is still sorted by its own values", async () => {
    const h = await setup({
      columnDefs: [
        { id: "name", field: "status", type: "string" },
        { id: "status", field: "name", type: "string" },
      ],
    });
    const sort = [{ columnId: "name", direction: "asc" }] as const;
    expect(applied(h, changed(h, { sort })).applied.sort).toEqual(sort);
  });

  it("R9 an automatic width is measured again for another adapter", async () => {
    const h = await setup();
    h.grid.setColumnWidth("name", "auto");
    const long = rows.map((r) => ({ ...r, name: r.name.repeat(12) }));
    h.grid.setAdapter(
      new InMemoryAdapter<Row>({ rows: long, columns: schema, getRowId: (r) => r.id }),
    );
    await h.settle();
    const width = () => h.grid.getSnapshot().columnLayout.widths["name"];
    const shown = width();
    h.grid.setColumnVisibility("due", false); // nothing to do with it
    expect(shown).toBe(width());
  });

  it("R10 a focus move computes no layout, with views as without (PF-FOCUS)", async () => {
    const h = await setup();
    const layouts = vi.mocked(computeColumnLayout);
    layouts.mockClear();
    for (const { id } of rows) h.grid.focusCell(id, "name");
    expect(layouts).toHaveBeenCalledTimes(0);
  });
});
