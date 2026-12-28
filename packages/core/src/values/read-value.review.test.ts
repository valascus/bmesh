import { afterEach, describe, expect, it } from "vitest";
import type { Predicate, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";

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
const read = async (
  values: readonly unknown[],
  column: ColumnDef<Cell>,
  query: Partial<Query<Cell>>,
) => {
  const range = { kind: "offset", offset: 0, limit: 10_000 } as const;
  const answer = await adapterOf(values, column).getRows({ range, ...query });
  if (!answer.ok || answer.value.kind !== "flat") throw new Error("no rows");
  return answer.value.rows.map(({ v }) => v);
};
const sorted = (values: readonly unknown[], column: ColumnDef<Cell>) =>
  read(values, column, { sort: [{ field: "v", direction: "asc" }] });
const matching = (
  values: readonly unknown[],
  column: ColumnDef<Cell>,
  op: string,
  value?: unknown,
) => {
  const predicate = { field: "v", op, value } as Predicate<Cell>;
  return read(values, column, { filter: { kind: "predicate", predicate } });
};

describe("review 1: a row without a date is in no range of dates", () => {
  const values = [null, "2026-03-01"];
  it("`lte` and `lt`", async () => {
    expect(await matching(values, columnOf("date"), "lte", "2026-03-05")).toEqual(["2026-03-01"]);
    expect(await matching(values, columnOf("date"), "lt", "2026-03-05")).toEqual(["2026-03-01"]);
  });
  it("and it is not January 1 of 1970", async () => {
    process.env.TZ = "UTC";
    expect(await matching(values, columnOf("date"), "eq", "1970-01-01")).toEqual([]);
  });
  it("an end of a range that is null matches nothing, as in the other types", async () => {
    const column = columnOf("date");
    expect(await matching(values, column, "gte", null)).toEqual([]);
    expect(await matching(values, column, "between", [null, "2026-03-05"])).toEqual([]);
  });
});

it("review 2: a range finds text with a space before the time, as SQL writes it", async () => {
  const texts = ["2026-03-04 09:00:00", "2026-03-05 09:30:00", "2026-03-06 01:00:00"];
  expect(await matching(texts, columnOf("date"), "gte", "2026-03-05")).toEqual(texts.slice(1));
});

describe("review 3: moments sort by the moment where the clock goes back to midnight", () => {
  for (const [timeZone, hour] of [
    ["Atlantic/Azores", "2026-10-25T0"], // 01:00 becomes 00:00 at 01:00Z
    ["America/Havana", "2026-11-01T0"], // 01:00 becomes 00:00 at 05:00Z
  ] as const) {
    it(timeZone, async () => {
      const first = timeZone === "Atlantic/Azores" ? 0 : 4;
      const early = new Date(`${hour}${first}:45:00Z`);
      const late = new Date(`${hour}${first + 1}:15:00Z`);
      const column = columnOf("date", { timeZone });
      expect(await sorted([late, early], column)).toEqual([early, late]);
      expect(await matching([early, late], column, "gt", early)).toEqual([late]);
    });
  }
});

describe("review 4: an order finer than a ms stays", () => {
  it("text with microseconds, as Postgres writes it", async () => {
    const [a, b] = ["2026-03-05T09:00:00.123456Z", "2026-03-05T09:00:00.123457Z"];
    expect(await sorted([b, a], columnOf("date"))).toEqual([a, b]);
    expect(await matching([a, b], columnOf("date"), "eq", a)).toEqual([a]);
  });
  it("a `sortValue` with a fraction", async () => {
    const column = columnOf("date", { sortValue: ({ v }: Cell) => v });
    expect(await sorted([1.75, 1.5, 1.25], column)).toEqual([1.25, 1.5, 1.75]);
  });
});

it("review 5: a `filterValue` that is a BigInt does not throw", async () => {
  const column = columnOf("date", { filterValue: ({ v }: Cell) => v });
  expect(await matching([1_772_700_000_000n], column, "eq", 1_772_700_000_000n)).toHaveLength(1);
});

describe("review 6: text of an hour is about the hour that the cell shows, on the day of a clock change", () => {
  // 09:30 in New York, after the clock went back and forward.
  for (const [day, moment] of [
    ["2026-11-01", "2026-11-01T14:30:00Z"],
    ["2026-03-08", "2026-03-08T13:30:00Z"],
  ] as const) {
    it(day, async () => {
      const column = columnOf("date", { timeZone: "America/New_York" });
      expect(await matching([moment], column, "eq", `${day}T09:30:00`)).toEqual([moment]);
    });
  }
});

describe("review 7: what the check of the overlay's zone refuses", () => {
  const open = (column: ColumnDef<Cell>, timeZone: string) =>
    createGrid<Cell>({
      adapter: adapterOf([new Date(0)], column),
      getRowId: ({ id }) => id,
      columns: [{ id: "v", dateFormat: { timeZone }, formatValue: () => "own" }],
    }).destroy();
  it("not the zone of the system, which is the default", () => {
    process.env.TZ = "Europe/Lisbon";
    expect(() => open(columnOf("date"), "Europe/Lisbon")).not.toThrow();
  });
  it("not a column that is no `date`, whose definition has no `timeZone`", () => {
    expect(() => open(columnOf("string"), "Asia/Tokyo")).not.toThrow();
  });
});

it("review 8: an amount that is an object, as of a decimal library, equals its text", async () => {
  const amount = { toString: () => "10.00" };
  expect(await matching([amount], columnOf("currency"), "eq", "10.00")).toHaveLength(1);
});
