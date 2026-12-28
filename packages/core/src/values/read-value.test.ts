import { afterEach, describe, expect, it, vi } from "vitest";
import type { AggregationClause, Predicate, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { createGrid } from "../grid/create-grid";
import { defaultFormatValue } from "../grid/default-format-value";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { getSelectionSummary } from "../selection/selection-summary";
import { scopedSelection } from "../selection/selection-store";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { querySurface } from "../query/query-surface";
import { totals } from "../totals/totals";
import { viewState } from "../view-state/view-state-controller";

interface Cell {
  readonly id: string;
  readonly v: unknown;
}
const systemZone = process.env.TZ;
afterEach(() => {
  if (systemZone === undefined) delete process.env.TZ;
  else process.env.TZ = systemZone;
});

const columnOf = (type: string, extra: object = {}): ColumnDef<Cell> =>
  ({ id: "v", field: "v", type, ...extra }) as ColumnDef<Cell>;
const adapterOf = (values: readonly unknown[], column: ColumnDef<Cell>) =>
  new InMemoryAdapter<Cell>({
    rows: values.map((v, i) => ({ id: String(i).padStart(4, "0"), v })),
    columns: [column],
    getRowId: ({ id }) => id,
  });
const range = { kind: "offset", offset: 0, limit: 10_000 } as const;
const read = async (
  values: readonly unknown[],
  column: ColumnDef<Cell>,
  query: Partial<Query<Cell>>,
) => {
  const answer = await adapterOf(values, column).getRows({ range, ...query });
  if (!answer.ok || answer.value.kind !== "flat") throw new Error("no rows");
  return answer.value;
};
const sorted = async (values: readonly unknown[], column: ColumnDef<Cell>) =>
  (await read(values, column, { sort: [{ field: "v", direction: "asc" }] })).rows.map(({ v }) => v);
const matching = async (
  values: readonly unknown[],
  column: ColumnDef<Cell>,
  op: string,
  value?: unknown,
) => {
  const predicate = { field: "v", op, value } as Predicate<Cell>;
  return (await read(values, column, { filter: { kind: "predicate", predicate } })).rows.map(
    ({ v }) => v,
  );
};
const outermost = async (values: readonly unknown[], column: ColumnDef<Cell>) => {
  const { aggregates } = await read(values, column, {
    aggregations: [
      { field: "v", function: "min", as: "min" },
      { field: "v", function: "max", as: "max" },
    ],
  });
  return [aggregates?.["min"], aggregates?.["max"]];
};
const shownIn = (
  value: unknown,
  column: ColumnDef<Cell>,
  dateFormat?: Intl.DateTimeFormatOptions,
) =>
  defaultFormatValue(
    value,
    {} as Cell,
    {
      kind: "schema",
      id: "v",
      column,
      copyable: true,
      ...(dateFormat && { overlay: { id: "v", dateFormat } }),
    },
    { locale: "en-US", messages: {}, now: () => 0 },
  );

describe.each(["currency", "number"])("T-VM-20 decimal text in a %s column", (type) => {
  const column = columnOf(type);
  it("sorts by the amount, mixed with numbers", async () => {
    expect(await sorted(["10", 9, "2", 10.5, "-3", -2.5, "1e1", null], column)).toEqual([
      "-3",
      -2.5,
      "2",
      9,
      "10",
      "1e1",
      10.5,
      null,
    ]);
  });

  it("tells amounts apart that are one JS number, and that have more than 10 decimals", async () => {
    const near = ["9007199254740993.02", "9007199254740993.01", 9007199254740992, "0.00000000002"];
    expect(await sorted([...near, 0.00000000001], column)).toEqual([
      0.00000000001,
      "0.00000000002",
      9007199254740992,
      "9007199254740993.01",
      "9007199254740993.02",
    ]);
    expect(await matching(near, column, "gt", "9007199254740993.01")).toEqual([near[0]]);
    expect(await matching(["0.1", 0.1, "0.1000000000000000055"], column, "eq", 0.1)).toEqual([
      "0.1",
      0.1,
    ]);
  });

  it("filters by the amount in any form: exponent, zeros, a plus, a true minus", async () => {
    const values = [
      "1e3",
      "1000.00",
      1000,
      "+1000",
      "0.0000001",
      1e-7,
      "\u22125",
      -5,
      0,
      -0,
      "n/a",
    ];
    expect(await matching(values, column, "eq", 1000)).toEqual(["1e3", "1000.00", 1000, "+1000"]);
    expect(await matching(values, column, "eq", "0.0000001")).toEqual(["0.0000001", 1e-7]);
    expect(await matching(values, column, "lt", "-4")).toEqual(["\u22125", -5]);
    expect(await matching(values, column, "in", ["0.00"])).toEqual([0, -0]);
    expect(await matching(values, column, "eq", "n/a")).toEqual(["n/a"]);
  });

  it("finds the least and the most, and says when an amount cannot be read", async () => {
    expect(await outermost(["2", "10", 9, null, ""], column)).toEqual(["2", "10"]);
    expect(await outermost(["9007199254740993.02", "9007199254740993.01"], column)).toEqual([
      "9007199254740993.01",
      "9007199254740993.02",
    ]);
    const unknown = [expect.objectContaining({ value: null, unknown: true })];
    expect(await outermost([5, "n/a"], column)).toEqual([unknown, unknown]);
    expect(await outermost([null, ""], column)).toEqual([null, null]);
  });

  it("shows every digit", () => {
    expect(shownIn("12345678901234567.89", columnOf(type, { currency: "EUR" }))).toMatch(
      /^€?12,345,678,901,234,567\.89$/,
    );
  });
});

it("T-VM-21 text in a column of text is not an amount", async () => {
  expect(await sorted(["10", "9", "2"], columnOf("string"))).toEqual(["10", "2", "9"]);
  expect(await matching(["1.0", "1"], columnOf("string"), "eq", "1")).toEqual(["1"]);
});

describe("T-VM-22 a day filter is about the day that the cell shows", () => {
  const NEW_YORK = "America/New_York";
  const late = "2026-03-06T03:00:00Z"; // 22:00 on March 5 in New York, 12:00 on March 6 in Tokyo
  const forms = [late, new Date(late), Date.parse(late), "2026-03-05T22:00:00-05:00"];

  for (const [how, zone, extra] of [
    ["of the column", "UTC", { timeZone: NEW_YORK }],
    ["of the system", NEW_YORK, {}],
  ] as const) {
    it(`in the zone ${how}`, async () => {
      process.env.TZ = zone;
      const column = columnOf("date", extra);
      expect(forms.map((value) => shownIn(value, column))).toEqual(forms.map(() => "3/5/2026"));
      expect(await matching(forms, column, "eq", "2026-03-05")).toEqual(forms);
      expect(await matching(forms, column, "lte", "2026-03-05")).toEqual(forms);
      expect(await matching(forms, column, "between", ["2026-03-05", "2026-03-05"])).toEqual(forms);
      expect(await matching(forms, column, "in", ["2026-03-05"])).toEqual(forms);
      expect(await matching(forms, column, "gt", "2026-03-05")).toEqual([]);
      expect(await matching(forms, column, "neq", "2026-03-05")).toEqual([]);
      expect(await matching(forms, column, "eq", "2026-03-06")).toEqual([]);
    });
  }

  it("and another day in another zone", async () => {
    const column = columnOf("date", { timeZone: "Asia/Tokyo" });
    expect(await matching(forms, column, "eq", "2026-03-06")).toEqual(forms);
  });

  it("text without a zone is that day everywhere", async () => {
    const texts = ["2026-03-05", "2026-03-05T00:15:00", "2026-03-05T23:45:00"];
    for (const zone of ["Pacific/Kiritimati", "UTC", "Pacific/Pago_Pago"]) {
      process.env.TZ = zone;
      for (const column of [columnOf("date"), columnOf("date", { timeZone: "Asia/Tokyo" })]) {
        expect(await matching(texts, column, "eq", "2026-03-05")).toEqual(texts);
      }
    }
  });

  it("a moment is compared as a moment", async () => {
    const column = columnOf("date", { timeZone: NEW_YORK });
    expect(await matching(forms, column, "eq", new Date(late))).toEqual(forms);
    expect(await matching(forms, column, "gt", "2026-03-06T02:59:59Z")).toEqual(forms);
    expect(await matching(forms, column, "gt", late)).toEqual([]);
  });

  it("text that is no date is only equal to itself, and in no range", async () => {
    const texts = ["soon", "2026-02-31", "2026-03-05"];
    const column = columnOf("date");
    expect(await matching(texts, column, "eq", "soon")).toEqual(["soon"]);
    expect(await matching(texts, column, "gte", "2026-01-01")).toEqual(["2026-03-05"]);
  });
});

describe("T-VM-23 moments sort by the moment, also when the clock changes", () => {
  // In New York the clock goes back at 06:00Z on November 1, and forward at 07:00Z on March 8.
  const changes = [
    [
      "2026-11-01T04:30:00Z",
      "2026-11-01T05:30:00Z",
      "2026-11-01T06:10:00Z",
      "2026-11-02T04:59:00Z",
    ],
    [
      "2026-03-08T05:30:00Z",
      "2026-03-08T06:59:00Z",
      "2026-03-08T07:01:00Z",
      "2026-03-09T03:59:00Z",
    ],
  ];
  for (const zone of [undefined, "America/New_York"]) {
    it(`in the zone of the ${zone ? "column" : "system"}`, async () => {
      process.env.TZ = zone ? "Asia/Tokyo" : "America/New_York";
      const column = columnOf("date", zone ? { timeZone: zone } : {});
      for (const inOrder of changes) {
        const mixed = inOrder.map((text, i) => (i % 2 ? new Date(text) : text));
        expect(await sorted([...mixed].reverse(), column)).toEqual(mixed);
        expect(await outermost([...mixed].reverse(), column)).toEqual([mixed[0], mixed.at(-1)]);
        // All of them are one day of 25 or 23 hours.
        expect(await matching(mixed, column, "eq", inOrder[0]!.slice(0, 10))).toEqual(mixed);
      }
    });
  }

  it("puts a day without a zone among the moments of the days that are shown", async () => {
    const column = columnOf("date", { timeZone: "America/New_York" });
    const inOrder = ["2026-03-05", "2026-03-06T03:00:00Z", "2026-03-06", "2026-03-06T06:00:00Z"];
    expect(await sorted([...inOrder].reverse(), column)).toEqual(inOrder);
  });

  it("keeps the hour of text that the clock of the zone skips", async () => {
    const column = columnOf("date", { timeZone: "America/New_York" });
    const inOrder = ["2026-03-08T01:45:00", "2026-03-08T02:30:00", "2026-03-08T03:10:00"];
    expect(await sorted([...inOrder].reverse(), column)).toEqual(inOrder);
  });

  it("agrees with the cell and with the clock for many moments in many zones", async () => {
    const zones = ["America/Sao_Paulo", "Asia/Kathmandu", "Australia/Lord_Howe", "Pacific/Apia"];
    let seed = 11;
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (const timeZone of zones) {
      const column = columnOf("date", { timeZone });
      const day = new Intl.DateTimeFormat("sv", { timeZone });
      // Hours around the changes of 2011 (Apia lost a day) and any other time since 1990.
      const values = Array.from({ length: 300 }, (_, i) =>
        Math.floor(i % 2 ? 6.3e11 + next() * 1.2e12 : 1.2987e12 + next() * 3.2e10),
      );
      expect(await sorted(values, column)).toEqual([...values].sort((a, b) => a - b));
      for (const at of values.slice(0, 40)) {
        const same = values.filter((value) => day.format(value) === day.format(at));
        expect(await matching(values, column, "eq", day.format(at))).toEqual(same);
      }
    }
  });
});

describe("T-VM-24 the zone is on the definition", () => {
  const warned = (extra: object, overlay: object) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const grid = createGrid<Cell>({
      adapter: adapterOf([new Date(0)], columnOf("date", extra)),
      getRowId: ({ id }) => id,
      columns: [{ id: "v", ...overlay }],
    });
    grid.setColumnOverlays([{ id: "v", ...overlay }]);
    const said = warn.mock.calls.map(([text]) => String(text));
    warn.mockRestore();
    return { grid, said };
  };
  const inZone = (timeZone: string) => ({ dateFormat: { dateStyle: "short", timeZone } as const });

  it("an overlay may show another zone, and development says once what the filter reads", () => {
    process.env.TZ = "Europe/Lisbon";
    for (const [extra, own] of [
      [{}, "Europe/Lisbon"],
      [{ timeZone: "Asia/Tokyo" }, "Asia/Tokyo"],
    ] as const) {
      const { grid, said } = warned(extra, inZone("UTC"));
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(new RegExp(`"v".*"UTC".*"${own}".*timeZone`));
      grid.destroy();
    }
  });

  it("nothing is said of the same zone, that of the system too, or of an own text", () => {
    process.env.TZ = "Europe/Lisbon";
    for (const { grid, said } of [
      warned({}, inZone("Europe/Lisbon")),
      warned({ timeZone: "UTC" }, inZone("UTC")),
      warned({}, { ...inZone("UTC"), formatValue: () => "own" }),
      warned({}, {}),
    ]) {
      expect(said).toEqual([]);
      grid.destroy();
    }
  });

  it("a switch of the zone writes the cells anew and reads nothing", async () => {
    const adapter = adapterOf(["2026-03-05T20:00:00Z"], columnOf("date", { timeZone: "UTC" }));
    const getRows = vi.spyOn(adapter, "getRows");
    const grid = createGrid<Cell>({ adapter, getRowId: ({ id }) => id });
    await expect.poll(() => grid.getFormattedCellValue("0000", "v")).toBe("3/5/2026");
    const reads = getRows.mock.calls.length;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    grid.setColumnOverlays([{ id: "v", dateFormat: { timeZone: "Asia/Tokyo" } }]);
    warn.mockRestore();
    expect(grid.getFormattedCellValue("0000", "v")).toBe("3/6/2026");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(getRows.mock.calls).toHaveLength(reads);
    grid.destroy();
  });

  it("a computed column says it too, and a saved view keeps it", async () => {
    process.env.TZ = "UTC";
    const adapter = new InMemoryAdapter<Cell>({
      rows: [{ id: "1", v: "2026-03-05T20:00:00Z" }],
      columns: [columnOf("date")],
      getRowId: ({ id }) => id,
      computedColumns: computeColumns((_, row) => row.v),
    });
    const grid = createGrid<Cell>({
      adapter,
      getRowId: ({ id }) => id,
      querySurface: querySurface(),
      viewState: viewState(),
    });
    const due = { id: "due", expression: "v", dataType: "date", timeZone: "Asia/Tokyo" } as const;
    expect(grid.setComputedColumns([due]).ok).toBe(true);
    const day = { kind: "predicate", predicate: { field: "due", op: "eq", value: "2026-03-06" } };
    expect(grid.setFilterSlot("quick:day", day as never)).toEqual({ ok: true, value: undefined });
    await expect.poll(() => grid.getLoadedRows().length).toBe(1);
    expect(grid.getFormattedCellValue("1", "due")).toBe("3/6/2026");
    const saved = JSON.parse(JSON.stringify(grid.getViewState()));
    grid.setFilterSlot("quick:day", undefined);
    grid.setComputedColumns([]);
    expect(grid.applyViewState(saved).ok).toBe(true);
    await expect.poll(() => grid.getFormattedCellValue("1", "due")).toBe("3/6/2026");
    grid.destroy();
  });

  it("a CSV of the adapter has the day of that zone", async () => {
    process.env.TZ = "UTC";
    const adapter = adapterOf(
      [new Date("2026-03-05T20:00:00Z")],
      columnOf("date", { timeZone: "Asia/Tokyo" }),
    );
    const file = await adapter.exportRows({ format: "csv", scope: "all" } as never);
    expect(file.ok && file.value).toBe("v\r\n2026-03-06");
  });
});

describe("T-VM-25 a sum is of the field that its clause names", () => {
  interface Line {
    readonly id: string;
    readonly price: string;
    readonly amount: string;
    readonly kind: string;
  }
  // The id of each column is the field of another one.
  const columns: ColumnDef<Line>[] = [
    { id: "amount", field: "price", type: "currency" },
    { id: "quantity", field: "amount", type: "currency" },
    { id: "kind", field: "kind", type: "string" },
  ];
  const rows: Line[] = [
    { id: "1", price: "100", amount: "5", kind: "a" },
    { id: "2", price: "200", amount: "7", kind: "a" },
  ];
  const getRowId = ({ id }: Line) => id;
  const open = async () => {
    const adapter = new InMemoryAdapter<Line>({ rows, columns, getRowId });
    const grid = createGrid<Line>({
      adapter,
      getRowId,
      selection: scopedSelection(),
      totals: totals({ columns: ["amount", "quantity"] }),
    });
    await expect.poll(() => grid.getSnapshot().totals?.status).toBe("ready");
    return grid;
  };

  it("in the totals", async () => {
    const grid = await open();
    expect(grid.getSnapshot().totals?.values).toEqual({ amount: "300", quantity: "12" });
    grid.destroy();
  });

  it("in the groups", async () => {
    const adapter = new InMemoryAdapter<Line>({ rows, columns, getRowId });
    const answer = await adapter.getRows({
      range,
      groupBy: [{ field: "kind" }],
      aggregations: [{ field: "amount", function: "sum", as: "sum" }],
    });
    if (!answer.ok || answer.value.kind !== "grouped") throw new Error("no groups");
    expect(answer.value.groups[0]?.aggregations).toEqual({ sum: "12" });
  });

  it("in the selection, loaded or not", async () => {
    const grid = await open();
    const aggregations: AggregationClause<Line>[] = [
      { field: "amount", function: "sum", as: "sum" },
    ];
    for (const select of [() => grid.selectRows(["1", "2"]), () => grid.selectAllMatching()]) {
      select();
      const summary = await getSelectionSummary(grid, { aggregations });
      expect(summary.ok && summary.value.byDimension[0]?.value).toBe("12");
    }
    grid.destroy();
  });
});
