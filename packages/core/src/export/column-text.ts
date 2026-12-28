import { cellText, type OutputType } from "./cell-text";
import { dayTextOf, valueReader } from "../values/read-value";
import type { OutputColumn } from "./output-columns";

const TIME_PARTS = ["timeStyle", "hour", "minute", "second", "fractionalSecondDigits"] as const;

/** What the values of a column are in a file, a copy or a workbook: the one place that decides it. */
export const outputTypeOf = <TRow>({
  column: { type },
  of: { overlay },
}: Pick<OutputColumn<TRow>, "column" | "of">): OutputType =>
  type === "date" && TIME_PARTS.some((part) => overlay?.dateFormat?.[part] !== undefined)
    ? "datetime"
    : type;

/** The time zone that a date column shows; undefined for that of the system. */
export const zoneOfColumn = <TRow>({
  column,
  of: { overlay },
}: Pick<OutputColumn<TRow>, "column" | "of">): string | undefined =>
  column.type === "date" ? (overlay?.dateFormat?.timeZone ?? column.timeZone) : undefined;

/**
 * The value of a column as a file has it. In a `date` column that is a `Date` at the start of the day that the
 * grid shows, on the user's clock: a day of another time zone (`timeZone`) is the same day here.
 */
export const outputValue = <TRow>(
  column: Pick<OutputColumn<TRow>, "column" | "of" | "value">,
): ((row: TRow) => unknown) => {
  const { value } = column;
  if (column.column.type !== "date") return value;
  const isDay = outputTypeOf(column) === "date";
  const timeZone = zoneOfColumn(column);
  const read = valueReader({ type: "date", timeZone });
  return (row) => {
    const own = value(row);
    const date = typeof own === "number" ? new Date(own) : own;
    if (!(date instanceof Date) || Number.isNaN(+date) || !isDay || !timeZone) return date;
    const day = new Date(dayTextOf(read(date)));
    const here = new Date(2000, 0);
    here.setFullYear(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
    return here;
  };
};

/** How the values of a column are written as text. */
export const columnWriter = <TRow>(
  column: Pick<OutputColumn<TRow>, "column" | "of">,
): ((value: unknown) => string) => {
  const type = outputTypeOf(column);
  return (value) => (value instanceof Date && Number.isNaN(+value) ? "" : cellText(value, type));
};
