import { cellText, type OutputType, type TextAmounts } from "@bmesh/core";
import ExcelJS from "exceljs";
import { styleCell } from "./style-cell";

export interface ExcelExportInput {
  sheetName?: string;
  header: readonly string[];
  /**
   * A row above the header with the name of the group that each column is in, or undefined. Neighbours with one
   * name share a merged cell.
   */
  columnGroups?: readonly (string | undefined)[] | undefined;
  /** Native cell values: numbers/Dates stay typed; strings are formula-sanitized. */
  rows: readonly (readonly unknown[])[];
  /**
   * What the values of each column are, `columnTypes` of `buildContent`. An amount that is a decimal string is
   * a number cell when that keeps each of its digits, and a `Date` of a `date` column is its day.
   */
  columnTypes?: readonly OutputType[] | undefined;
  /** The time zone that the times of each column are shown in, `timeZones` of `buildContent`: the user's own. */
  timeZones?: readonly (string | undefined)[] | undefined;
  /** Optional tone token per cell (data-row index, column index) → tone. */
  toneByCell?: (rowIndex: number, colIndex: number) => string | undefined;
}

/** Digits that a number cell keeps. */
const MAX_DIGITS = 15;
const DAY = "yyyy-mm-dd";

interface Cell {
  readonly value: ExcelJS.CellValue;
  readonly numFmt?: string;
  readonly isTextAmount?: boolean;
}

/** A decimal string as a number that shows the same digits; undefined when it would not. */
const asNumber = (text: string): Cell | undefined => {
  const parts = /^-?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!parts) return undefined;
  const [, whole = "", decimals = ""] = parts;
  const value = Number(text);
  const isExact =
    `${whole}${decimals}`.replace(/^0+/, "").length <= MAX_DIGITS &&
    value.toFixed(decimals.length) === text;
  return isExact
    ? { value, numFmt: decimals ? `0.${"0".repeat(decimals.length)}` : "0" }
    : undefined;
};

/**
 * The date and the time on a clock: the user's, or that of `timeZone`. A sheet has no time zones, and shows
 * what a `Date` is in UTC.
 */
const onClock = (at: Date, timeZone?: string): Date => {
  const offset = timeZone === undefined ? -at.getTimezoneOffset() * 60_000 : offsetIn(timeZone, at);
  return new Date(+at + offset);
};

const offsetIn = (timeZone: string, at: Date): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const of = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value);
  const clock = new Date(0);
  clock.setUTCFullYear(of("year"), of("month") - 1, of("day"));
  clock.setUTCHours(of("hour"), of("minute"), of("second"));
  return +clock - Math.floor(+at / 1_000) * 1_000;
};

const toCell = (value: unknown, type?: OutputType, timeZone?: string): Cell => {
  if (value == null) return { value: null };
  if (value instanceof Date) {
    if (Number.isNaN(+value)) return { value: null };
    if (type !== "date") return { value: onClock(value, timeZone), numFmt: `${DAY} hh:mm:ss` };
    // The start of a day on the clock of the user: `outputValue` of core did the time zone.
    const day = new Date(0);
    day.setUTCFullYear(value.getFullYear(), value.getMonth(), value.getDate());
    return { value: day, numFmt: DAY };
  }
  if (typeof value === "number" || typeof value === "boolean") return { value };
  const text = String(value);
  if (type === "number" || type === "currency") {
    const cell = asNumber(text);
    if (cell) return cell;
    const written = cellText(text, type);
    // What was guarded is a formula, or text: no amount that a sum could miss.
    return { value: written, isTextAmount: written === text && /\d/.test(text) };
  }
  return { value: cellText(text, type) };
};

/**
 * Builds an .xlsx as bytes. ExcelJS is a peer dependency of @bmesh/export-excel. `textAmounts` of the result has
 * the places of amounts that are text, because a number cell keeps 15 digits: a sum in the sheet leaves them
 * out.
 */
export const buildExcelWorkbook = async (
  input: ExcelExportInput,
): Promise<Uint8Array & TextAmounts> => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(input.sheetName ?? "Sheet1");
  const textAmounts: (readonly [row: number, column: number])[] = [];

  const groups = input.columnGroups;
  if (groups?.some((name) => name !== undefined)) {
    sheet.addRow([...groups]);
    for (let from = 0; from < groups.length;) {
      let to = from + 1;
      while (to < groups.length && groups[to] === groups[from]) to += 1;
      if (groups[from] !== undefined && to > from + 1) sheet.mergeCells(1, from + 1, 1, to);
      from = to;
    }
  }
  sheet.addRow([...input.header]);

  input.rows.forEach((row, rowIndex) => {
    const cells = row.map((value, i) =>
      toCell(value, input.columnTypes?.[i], input.timeZones?.[i]),
    );
    const excelRow = sheet.addRow(cells.map(({ value }) => value));
    cells.forEach(({ numFmt, isTextAmount }, colIndex) => {
      if (isTextAmount) textAmounts.push([rowIndex, colIndex]);
      if (numFmt !== undefined) excelRow.getCell(colIndex + 1).numFmt = numFmt;
      const tone = input.toneByCell?.(rowIndex, colIndex);
      const fill = tone && styleCell({ tone }).fill;
      if (fill) excelRow.getCell(colIndex + 1).fill = fill;
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Object.assign(new Uint8Array(buffer), { textAmounts });
};
