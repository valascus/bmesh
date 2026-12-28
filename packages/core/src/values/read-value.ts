/**
 * The one reading of a value by the type of its column: what a filter, a sort, `min` and `max` compare.
 * A cell shows the same day, the same moment and the same amount.
 */
import { formatDecimal, readAmount, rescaleMinor, type DecimalParts } from "./money";

// ─── Amounts ────────────────────────────────────────────────────────────────────

/** An amount that a JS number may not hold; `near` is the closest number. */
export interface ExactAmount extends DecimalParts {
  readonly near: number;
}

/** Whether the values of a column are amounts, as numbers or as decimal text. */
export const isAmountType = (type: string): boolean =>
  type === "number" || type === "currency" || type === "money";

/** So long a plain decimal has at most 15 digits, and no two of them are the same JS number. */
const PLAIN_AMOUNT = /^(?=.{1,15}$)-?\d+(\.\d+)?$/;

/** What `a` is more than `b`, in the smaller unit of the two. */
export const difference = (a: DecimalParts, b: DecimalParts): bigint => {
  const scale = Math.max(a.scale, b.scale);
  return rescaleMinor(a.minor, a.scale, scale) - rescaleMinor(b.minor, b.scale, scale);
};

const exactOf = (value: unknown): ExactAmount | undefined => {
  if (typeof value === "object") return value as ExactAmount;
  const parts = readAmount(value);
  return parts && { ...parts, near: Number(formatDecimal(parts.minor, parts.scale)) };
};

/**
 * Below, at or above 0, exact; NaN when one of them is no amount. A number counts by its shortest text.
 * The closest numbers never change places: only when they are the same do the digits tell.
 */
export const compareAmounts = (a: unknown, b: unknown): number => {
  const [left, right] = [exactOf(a), exactOf(b)];
  return left && right ? left.near - right.near || Number(difference(left, right)) : Number.NaN;
};

// ─── Dates ──────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

/** A day, its time and in that the time zone. Other text is no date. */
const DATE_TEXT = /^(\d{4}-\d\d-(\d\d))(T[\d:.]+(Z|[+-][\d:]+)?)?$/;

export interface DateReading {
  /** In ms. Of text without a zone: as if it were UTC. */
  readonly at: number;
  /** Text without a zone: that day and hour everywhere. Anything else is a moment. */
  readonly isEverywhere: boolean;
}

/** A `Date`, or an object that stands for one, a time in ms or ISO text; undefined for what is no date. */
export const readDate = (value: unknown): DateReading | undefined => {
  const isText = typeof value === "string";
  const [, day, date, time, zone] = (isText && DATE_TEXT.exec(value)) || [];
  const isEverywhere = isText && !zone;
  const at = +new Date(time && !zone ? `${value as string}Z` : (value as Date));
  // Chrome makes March 3 of February 31.
  return Number.isNaN(at) ||
    (isText && (!day || (+date! > 28 && !new Date(day).toJSON().startsWith(day))))
    ? undefined
    : { at, isEverywhere };
};

/** What the clock of a zone, or of the system, is ahead of UTC, in ms. */
const clockOf = (timeZone: string | undefined): ((at: number) => number) => {
  let clock: Intl.DateTimeFormat | undefined;
  const read = (at: number): number => {
    // Swedish writes a time as ISO does.
    clock ??= new Intl.DateTimeFormat("sv", { timeZone, dateStyle: "short", timeStyle: "medium" });
    return Date.parse(`${clock.format(at).replace(" ", "T")}Z`) - Math.floor(at / 1000) * 1000 || 0;
  };
  /** `Intl` is slow: it is asked once per day, but for a day on which the clock changes. */
  const days = new Map<number, number | undefined>();
  return (at) => {
    const day = Math.floor(at / DAY_MS);
    if (!days.has(day)) {
      const own = read(day * DAY_MS);
      days.set(day, own === read((day + 1) * DAY_MS) ? own : undefined);
    }
    return days.get(day) ?? read(at);
  };
};

/** Room for the ms of one day in a date key: the longest day has 25 hours. */
const DAY_KEY = 100_000_000;

/** The number of the day of a date key. */
export const dayOf = (key: number): number => Math.floor(key / DAY_KEY);

/** The day of a date key as `yyyy-mm-dd`. */
export const dayTextOf = (key: unknown): string =>
  new Date(dayOf(key as number) * DAY_MS).toISOString().slice(0, 10);

/**
 * A date as one number that has both the day that the cell shows and the order of the moments: the number
 * of that day, and the ms that have passed in it. When the clock goes back an hour, the second 01:30
 * comes after the first.
 */
const dateReader = (timeZone: string | undefined): ((value: unknown) => unknown) => {
  const aheadAt = clockOf(timeZone);
  /** Many rows have the same day. */
  const days = new Map<unknown, unknown>();
  const read = (value: unknown): unknown => {
    const date = readDate(value);
    if (!date) return plainValue(value);
    const { at, isEverywhere } = date;
    const ahead = isEverywhere ? 0 : aheadAt(at);
    const day = Math.floor((at + ahead) / DAY_MS);
    const ms = at + ahead - day * DAY_MS;
    // The clock may have changed since the day began.
    return day * DAY_KEY + ms + (isEverywhere ? 0 : aheadAt(at - ms) - ahead);
  };
  return (value) => {
    if (typeof value !== "string" || value.length > 10) return read(value);
    if (!days.has(value)) days.set(value, read(value));
    return days.get(value);
  };
};

// ─── The column decides ─────────────────────────────────────────────────────────

/** A value of a column of another type, or one that its type cannot read. */
const plainValue = (value: unknown): unknown => {
  if (value instanceof Date) return +value;
  return value == null || ["number", "string", "boolean"].includes(typeof value)
    ? value
    : String(value);
};

const readNumber = (value: unknown): unknown =>
  typeof value === "number"
    ? value
    : typeof value === "string" && PLAIN_AMOUNT.test(value)
      ? +value
      : (value != null && typeof value !== "object" && exactOf(value)) || plainValue(value);

/**
 * How the values of a column are read: an amount as a number or an `ExactAmount`, a date as a date key in
 * the `timeZone` of the column, else of the system. What the type cannot read stays text.
 */
export const valueReader = (column: {
  readonly type: string;
  readonly timeZone?: string;
}): ((value: unknown) => unknown) =>
  isAmountType(column.type)
    ? readNumber
    : column.type === "date"
      ? dateReader(column.timeZone)
      : plainValue;
