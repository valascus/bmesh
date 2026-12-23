import { cellText, type OutputType } from "./cell-text";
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

/**
 * The value of a column as a file has it. In a `date` column that is a `Date` at the start of the day that the
 * grid shows, on the user's clock: a day of another time zone (`dateFormat.timeZone`) is the same day here.
 */
export const outputValue = <TRow>(
  column: Pick<OutputColumn<TRow>, "column" | "of" | "value">,
): ((row: TRow) => unknown) => {
  const { value } = column;
  if (column.column.type !== "date") return value;
  const isDay = outputTypeOf(column) === "date";
  const timeZone = column.of.overlay?.dateFormat?.timeZone;
  const day =
    isDay && timeZone !== undefined
      ? new Intl.DateTimeFormat("en-US", {
          timeZone,
          year: "numeric",
          month: "numeric",
          day: "numeric",
        })
      : undefined;
  return (row) => {
    const own = value(row);
    const date = typeof own === "number" ? new Date(own) : own;
    if (!(date instanceof Date) || Number.isNaN(+date) || !day) return date;
    const [month = 1, dayOfMonth, year = 0] = day.format(date).split("/").map(Number);
    const here = new Date(2000, month - 1, dayOfMonth);
    here.setFullYear(year, month - 1, dayOfMonth);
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
