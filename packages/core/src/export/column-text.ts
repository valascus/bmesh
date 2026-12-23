import { cellText } from "./cell-text";
import type { OutputColumn } from "./output-columns";

/** `yyyy-mm-dd` of a date in the time zone of the user. */
const isoDay = (date: Date): string =>
  new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

const TIME_PARTS = ["timeStyle", "hour", "minute", "second", "fractionalSecondDigits"] as const;

/**
 * How the values of a column are written. A date is the day that the grid shows, so in the time zone of
 * its `dateFormat`; one that is shown with a time is ISO with its offset, as nothing may be cut in silence.
 */
export const columnWriter = <TRow>({
  column: { type },
  of: { overlay },
}: OutputColumn<TRow>): ((value: unknown) => string) => {
  if (type !== "date") {
    return (value) =>
      value instanceof Date && Number.isNaN(+value) ? "" : cellText(value, type);
  }
  const format = overlay?.dateFormat;
  const hasTime = TIME_PARTS.some((part) => format?.[part] !== undefined);
  const day =
    format?.timeZone === undefined
      ? undefined
      : new Intl.DateTimeFormat("en-US", {
          timeZone: format.timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        });
  return (value) => {
    const date = typeof value === "number" ? new Date(value) : value;
    if (!(date instanceof Date)) return cellText(date);
    if (Number.isNaN(+date)) return "";
    if (hasTime) return date.toISOString();
    if (!day) return isoDay(date);
    const [month, dayOfMonth, year = ""] = day.format(date).split("/");
    return `${year.padStart(4, "0")}-${month}-${dayOfMonth}`;
  };
};
