/** T-EX-19: a day is the same day in a file, a copy and a workbook, wherever the user is. */
import { afterEach, expect, it } from "vitest";
import {
  blockExport,
  createGrid,
  InMemoryAdapter,
  readCells,
  scopedSelection,
  type ColumnDef,
} from "@bmesh/core";
import { buildExcelWorkbook } from "./build-excel-workbook";
import { unzip } from "./unzip.harness";

/** The day of a cell, as a sheet shows it. */
const dayOf = (serial: string | undefined): string =>
  new Date(Math.floor(Number(serial) - 25_569) * 86_400_000).toISOString().slice(0, 10);

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const days = [
  "2026-01-01",
  "2026-07-01",
  "2026-12-31",
  // The clocks change: Lisbon, New York, Auckland, Santiago (where the day starts at 1:00 then).
  "2026-03-29",
  "2026-10-25",
  "2026-03-08",
  "2026-11-01",
  "2026-04-05",
  "2026-09-27",
  "2026-04-04",
  "2026-09-06",
];
interface Row {
  id: string;
  first: Date;
  last: Date;
  far: Date;
  moment: Date;
}

it.each([
  ["Europe/Lisbon", -60],
  ["America/New_York", 240],
  ["Pacific/Auckland", -720],
  ["America/Santiago", 240],
  ["UTC", 0],
])("T-EX-19 %s", async (timeZone, offsetInJuly) => {
  process.env.TZ = timeZone;
  expect(new Date(2026, 6, 1).getTimezoneOffset()).toBe(offsetInJuly);
  const rows = days.map((day): Row => {
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    return {
      id: day,
      first: new Date(y, m - 1, d),
      last: new Date(y, m - 1, d, 23, 59, 59),
      // One in the morning in Tokyo: that day there, and mostly another one here.
      far: new Date(`${day}T01:00:00+09:00`),
      moment: new Date(`${day}T10:30:00Z`),
    };
  });
  const columns = (["first", "last", "far", "moment"] as const).map(
    (id): ColumnDef<Row> => ({ id, field: id, type: "date" }),
  );
  const grid = createGrid<Row>({
    adapter: new InMemoryAdapter({ rows, columns, getRowId: (r) => r.id }),
    getRowId: (r) => r.id,
    selection: scopedSelection(),
    exporter: blockExport(),
    columns: [
      { id: "far", dateFormat: { timeZone: "Asia/Tokyo" } },
      { id: "moment", dateFormat: { dateStyle: "short", timeStyle: "short" } },
    ],
  });
  await new Promise((r) => setTimeout(r, 20));
  const expected = days.map((day) => [day, day, day, `${day}T10:30:00.000Z`]);

  const csv = await grid.exportData({ format: "csv" });
  if (!csv.ok) throw new Error(csv.error.message);
  const lines = String(csv.value.content).split("\r\n").slice(1);
  expect(lines.map((line) => line.split(","))).toEqual(expected);

  const copy = await readCells(grid, {
    anchor: { rowId: days[0]!, columnId: "first" },
    focus: { rowId: days.at(-1)!, columnId: "moment" },
  });
  if (copy.status !== "ready") throw new Error(copy.status);
  expect(copy.text.split("\r\n").map((line) => line.split("\t"))).toEqual(expected);

  const book = await grid.exportData({
    format: "xlsx",
    buildContent: ({ header, rawValues, columnTypes }) =>
      buildExcelWorkbook({ header, rows: rawValues, columnTypes: columnTypes! }),
  });
  if (!book.ok) throw new Error(book.error.message);
  const sheet = unzip(book.value.content as Uint8Array).get("xl/worksheets/sheet1.xml")!;
  const serials = new Map(
    [...sheet.matchAll(/<c r="([A-Z]\d+)"[^>]*><v>([^<]+)</g)].map((m) => [m[1], m[2]]),
  );
  const cells = days.map((_, i) => ["A", "B", "C"].map((c) => serials.get(`${c}${i + 2}`)));
  expect(cells.map((row) => row.map(dayOf))).toEqual(days.map((day) => [day, day, day]));
  expect(cells.flat().every((serial) => Number.isInteger(Number(serial)))).toBe(true);
  // A moment has its time, as the ISO text of the other two has it.
  expect(Number(serials.get("D2")) % 1).toBeCloseTo(10.5 / 24, 6);
  grid.destroy();
});
