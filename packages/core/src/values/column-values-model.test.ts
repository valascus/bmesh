import { describe, expect, it, vi } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import {
  compareSortKeys,
  createColumnValuesModel,
  createSearchPredicate,
  normalizeSortKey,
  remoteColumnCapability,
  resolveColumnValues,
  searchableColumnIds,
  sortRowsByKeys,
} from "./column-values-model";

interface Row {
  id: string;
  name: string;
  amount: string | null;
  qty: number | null;
  done: number;
  total: number;
  when: Date | null;
}

const row = (id: string, overrides: Partial<Row> = {}): Row => ({
  id,
  name: `Row ${id}`,
  amount: "1.00",
  qty: 1,
  done: 1,
  total: 2,
  when: null,
  ...overrides,
});

const progress: ColumnDef<Row> = {
  id: "progress",
  type: "custom",
  valueGetter: (r) => `${r.done}/${r.total}`,
  sortValue: (r) => r.done / r.total,
  filterValue: (r) => Math.round((r.done / r.total) * 100),
  searchText: (r) => `${r.done} of ${r.total}`,
  exportValue: (r) => `${r.done}/${r.total}`,
};

const columns: ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string" },
  { id: "amount", field: "amount", type: "currency", currency: "GBP" },
  { id: "qty", field: "qty", type: "number" },
  { id: "when", field: "when", type: "date" },
  progress,
  { id: "drawing", type: "custom", valueGetter: () => "svg" },
  { id: "secret", field: "name", type: "string", searchText: false },
];

describe("column value model (D-24, R-PRO-03)", () => {
  it("T-VM-06: sortValue defaults to the field value; declared sortValue wins; derived without one is unsortable", () => {
    const model = createColumnValuesModel(columns);
    expect(model.get("qty")?.sortValue?.(row("a", { qty: 7 }))).toBe(7);
    expect(model.get("progress")?.sortValue?.(row("a", { done: 1, total: 4 }))).toBe(0.25);
    expect(model.get("drawing")?.sortValue).toBeUndefined();
    // Money sorts as an exact decimal, not as text: "10.00" > "9.50".
    const amount = model.get("amount")?.sortValue;
    expect(amount?.(row("a", { amount: "10.00" }))).toBeGreaterThan(
      amount?.(row("b", { amount: "9.5" })) as bigint,
    );
    expect(normalizeSortKey("")).toBeNull();
    expect(normalizeSortKey(undefined)).toBeNull();
    expect(normalizeSortKey(Number.NaN)).toBeNull();
    expect(normalizeSortKey(new Date(5))).toBe(5);
  });

  it("T-VM-07: filterValue defaults to the field value; derived columns filter only through filterValue", () => {
    const model = createColumnValuesModel(columns);
    expect(model.get("name")?.filterValue?.(row("a"))).toBe("Row a");
    expect(model.get("progress")?.filterValue?.(row("a", { done: 1, total: 2 }))).toBe(50);
    expect(model.get("drawing")?.filterValue).toBeUndefined();
  });

  it("T-VM-08: searchText defaults to the display string; searchable set is text/custom/progress or declared", () => {
    const model = createColumnValuesModel(columns);
    expect(model.get("progress")?.searchText?.(row("a"))).toBe("1 of 2");
    expect(model.get("drawing")?.searchText?.(row("a"))).toBe("svg");
    expect(model.get("secret")?.searchText).toBeUndefined();
    // Hidden or visible is irrelevant: the model has no notion of visibility (OD-13).
    expect(
      searchableColumnIds([
        ...columns,
        { id: "hiddenNote", field: "name", type: "string", hidden: true },
      ]),
    ).toEqual(["name", "progress", "drawing", "hiddenNote"]);
    const match = createSearchPredicate<Row>("  ROW B ", [(r) => r.name]);
    expect(match(row("b"))).toBe(true);
    expect(match(row("c"))).toBe(false);
    expect(createSearchPredicate<Row>("   ", [])(row("x"))).toBe(true);
  });

  it("T-VM-08: exportValue defaults to the raw value and copyValue to the export value", () => {
    const when = new Date("2026-12-21T00:00:00.000Z");
    const resolvedWhen = resolveColumnValues(columns[3] as ColumnDef<Row>);
    expect(resolvedWhen.exportValue(row("a", { when }))).toBe(when);
    expect(resolvedWhen.copyValue(row("a", { when }))).toBe("2026-12-21T00:00:00.000Z");
    const resolvedProgress = resolveColumnValues(progress);
    expect(resolvedProgress.exportValue(row("a"))).toBe("1/2");
    expect(resolvedProgress.copyValue(row("a"))).toBe("1/2");
    const copy = resolveColumnValues<Row>({ ...progress, copyValue: () => 0.5 });
    expect(copy.copyValue(row("a"))).toBe(0.5);
  });

  it("T-VM-09: serverKey defaults to the field; a derived column without serverKey is not sortable/filterable remotely", () => {
    expect(remoteColumnCapability(columns[0] as ColumnDef<Row>)).toEqual({
      serverKey: "name",
      sortable: true,
      filterable: true,
      searchable: true,
    });
    expect(remoteColumnCapability(progress)).toEqual({
      serverKey: undefined,
      sortable: false,
      filterable: false,
      searchable: false,
    });
    expect(remoteColumnCapability<Row>({ ...progress, serverKey: "progressPct" })).toMatchObject({
      serverKey: "progressPct",
      sortable: true,
      filterable: true,
    });
    expect(
      remoteColumnCapability<Row>({
        id: "net",
        type: "custom",
        source: { kind: "computed", expression: "a - b" },
      }).serverKey,
    ).toBe("net");
  });

  it("T-QS-08: nulls last in both directions by default, first on request, row-id tiebreak (E-148)", () => {
    expect(compareSortKeys(null, 1, "asc")).toBe(1);
    expect(compareSortKeys(null, 1, "desc")).toBe(1);
    expect(compareSortKeys(null, 1, "desc", "first")).toBe(-1);
    const rows = [
      row("c", { qty: null }),
      row("b", { qty: 2 }),
      row("a", { qty: null }),
      row("d", { qty: 2 }),
    ];
    const sortValue = vi.fn((r: Row) => normalizeSortKey(r.qty));
    const sorted = sortRowsByKeys(rows, [{ sortValue, direction: "desc" }], (r) => r.id);
    expect(sorted.map((r) => r.id)).toEqual(["b", "d", "a", "c"]);
    // RK-16: one sortValue call per row, not per comparison.
    expect(sortValue).toHaveBeenCalledTimes(rows.length);
  });
});
