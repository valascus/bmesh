/** What the review of saved views found (P8-a, 2026-12-23), and combinations of the same kind. */
import { describe, expect, it, vi } from "vitest";
import type { FilterExpr } from "../adapter/query";
import { computeColumnLayout } from "../grid/column-layout";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { Sel } from "../selection/sel";
import { viewToStore, type ViewState } from "./view-state";
import {
  applied,
  changed,
  eq,
  rows,
  schema,
  setup,
  twice,
  type Harness,
  type Row,
} from "./view.harness";

vi.mock("../grid/column-layout", async (load) => {
  const real = await load<{ computeColumnLayout: typeof computeColumnLayout }>();
  return { ...real, computeColumnLayout: vi.fn(real.computeColumnLayout) };
});

const upper = { id: "upper", expression: "UPPER(name)", dataType: "string" } as const;
const bigint = { $bmeshBigInt: "10" };

describe("what the user sees and is told", () => {
  it("T-VS-19 select-all does not survive a view that computes the filtered column otherwise", async () => {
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
  ])("T-VS-20 a filter under a key that no view has is reported: %s", async (_, view) => {
    const h = await setup();
    const { dropped } = applied(h, { columns: h.grid.getViewState()!.columns, ...view });
    expect(dropped.some((d) => d.widensResult)).toBe(true);
  });

  it.each([
    ["amount", { op: "gte", value: "1,000" }],
    ["amount", { op: "between", value: ["a", "b"] }],
    ["due", { op: "gte", value: 5 }],
  ] as const)(
    "T-VS-21 a value that its column cannot compare (%s %j) shows every row: reported",
    async (id, model) => {
      const h = await setup();
      const { dropped } = applied(h, changed(h, { filters: { [id]: model } }));
      await h.settle();
      const isWhole = h.grid.getLoadedRows().length === rows.length;
      expect([isWhole, dropped.some((d) => d.widensResult)]).not.toEqual([true, false]);
    },
  );

  it("T-VS-22 a view leaves a quick slot with persist: false alone", async () => {
    const h = await setup();
    const own = eq("status", "open") as FilterExpr<Row>;
    h.grid.setFilterSlot("quick:mine", own, { persist: false });
    applied(h, changed(h, { filterSlots: { "quick:mine": eq("status", "done") } }));
    expect(h.grid.getFilterSlots()).toEqual({ "quick:mine": own });
  });

  it("T-VS-23 a refused setFilterSlot does not take the slot out of the views", async () => {
    const h = await setup();
    h.grid.setFilterSlot("quick:a", eq("status", "open") as FilterExpr<Row>);
    const refused = h.grid.setFilterSlot("quick:a", eq("nope", 1) as FilterExpr<Row>, {
      persist: false,
    });
    expect(refused.ok).toBe(false);
    h.grid.setSort([{ field: "amount", direction: "asc" }]);
    expect(Object.keys(h.grid.getViewState()!.filterSlots ?? {})).toEqual(["quick:a"]);
  });
});

describe("one step, and no throw", () => {
  it.each([
    ["a bigint", { filters: { amount: { op: "gte", value: bigint } } }],
    [
      "a data type that does not exist",
      {
        computedColumns: [{ ...upper, dataType: "bogus" }],
        filters: { upper: { op: "eq", value: "x" } },
      },
    ],
  ])(
    "T-VS-24 text with %s is refused or reported, and nothing is half applied",
    async (_, patch) => {
      const h = await setup();
      const before = h.grid.getViewState()!;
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
      const after = h.grid.getViewState()!;
      expect.soft(error).toBeUndefined();
      // Either all of it, with its event, or nothing.
      if (h.seen.applied.length === 0) expect(after).toEqual(before);
    },
  );

  it("T-VS-25 a view decides the layout of a computed column that an earlier view had", async () => {
    const h = await setup();
    const base = h.grid.getViewState()!;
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

    // The same when it was the app that took the column away.
    h.grid.setColumnWidth("twice", 333);
    h.grid.setComputedColumns([]);
    expect(applied(h, wanted).applied.columns).toEqual(wanted.columns);
  });

  it("T-VS-26 a column whose id is the field of another one is still sorted by its own values", async () => {
    const h = await setup({
      columnDefs: [
        { id: "name", field: "status", type: "string" },
        { id: "status", field: "name", type: "string" },
      ],
    });
    const sort = [{ columnId: "name", direction: "asc" }] as const;
    expect(applied(h, changed(h, { sort })).applied.sort).toEqual(sort);
    await h.settle();
    const shown = h.grid.getLoadedRows().map(({ status }) => status);
    expect(shown).toEqual([...shown].sort());
  });

  it("T-VS-27 an automatic width is measured again for another adapter", async () => {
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

  it("T-VS-28 a focus move computes no layout, with views as without (PF-FOCUS)", async () => {
    const h = await setup();
    const layouts = vi.mocked(computeColumnLayout);
    layouts.mockClear();
    for (const { id } of rows) h.grid.focusCell(id, "name");
    expect(layouts).toHaveBeenCalledTimes(0);
  });
});

describe("what is left out or refused", () => {
  it.each([
    ["no ticked value", { op: "in", values: [] }],
    ["an empty text", { op: "contains", value: "" }],
    ["one bound", { op: "between", value: ["", 5] }],
  ] as const)("T-VS-31 a filter with %s filters nothing: reported", async (_, model) => {
    const h = await setup();
    const id = model.op === "contains" ? "name" : "amount";
    const { dropped, applied: view } = applied(
      h,
      changed(h, { filters: { [id]: model as never } }),
    );
    expect(view.filters).toEqual({});
    expect(dropped).toEqual([{ facet: "filters", ref: id, widensResult: true }]);
  });

  it("T-VS-32 `initial` that throws: the grid opens with the default view, and says so", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const initial = () => {
      throw new Error("no storage");
    };
    const h = await setup({ view: { initial } });
    expect(h.grid.getLoadedRows()).toHaveLength(rows.length);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]![0]).toContain("could not be read");
  });

  it("T-VS-33 more filter values than a grid can handle are reported, and do not block", async () => {
    const h = await setup();
    const values = Array.from({ length: 40_000 }, (_, i) => i);
    const slots = { user: { kind: "id-in", ids: values.map(String) } } as const;
    const start = performance.now();
    const { dropped } = applied(
      h,
      changed(h, { filters: { amount: { op: "in", values } }, filterSlots: slots }),
    );
    expect(dropped.map((d) => [d.ref, d.widensResult])).toEqual([
      ["amount", true],
      ["user", true],
    ]);
    applied(h, changed(h, { filters: { amount: { op: "in", values: values.slice(0, 10_000) } } }));
    await h.settle();
    expect(performance.now() - start).toBeLessThan(1_500);
    expect(h.grid.getLoadedRows()).toHaveLength(rows.length);
  });

  it("T-VS-34 the groups that a user opened go with the defaults they belong to", async () => {
    const h = await setup();
    applied(h, changed(h, { groupBy: [{ columnId: "state" }] }));
    await h.settle();
    const group = h.grid.getSnapshot().rows[0]!.rowId;
    h.grid.toggleGroup(group);
    await h.settle();
    // The same groups and defaults: what the user opened stays.
    applied(h, changed(h, { columns: { widths: { name: 99 } } }));
    expect(h.grid.getState().expandedGroups).toEqual([group]);
    applied(h, changed(h, { expansionDefaults: ["expanded"] }));
    expect(h.grid.getState()).toMatchObject({ expandedGroups: [], collapsedGroups: [] });
    h.grid.toggleGroup(group);
    applied(h, changed(h, { expansionDefaults: [] }));
    expect(h.grid.getState().expandedGroups).toEqual([]);
    expect(h.grid.getState().collapsedGroups ?? []).toEqual([]);
  });

  it("T-VS-30 other columns are no change of the user: `columns`, and the view of before is stored", async () => {
    const h = await setup();
    const own = applied(h, changed(h, { filters: { amount: { op: "gte", value: 50 } } })).applied;
    h.reset();
    const more = [...schema, { id: "extra", field: "name", type: "string" } as const];
    h.grid.setAdapter(new InMemoryAdapter<Row>({ rows, columns: more, getRowId: (r) => r.id }));
    expect(h.seen.changes).toEqual([{ facets: ["order"], origin: "columns" }]);
    expect(viewToStore(h.grid.getViewState()!)).toBe(own);
    const lost = applied(h, changed(h, { filters: { gone: { op: "isNull" } } })).applied;
    expect(viewToStore(lost)).toBe(own);
    h.grid.setColumnWidth("name", 88);
    const last = h.grid.getViewState()!;
    expect(viewToStore(last)).toBe(last);
  });
});
