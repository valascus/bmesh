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
  const at = isText
    ? Date.parse(day && time && !zone ? `${value}Z` : value)
    : typeof value === "number" || (value && typeof value === "object")
      ? +new Date(+(value as number))
      : Number.NaN;
  // Chrome makes March 3 of February 31.
  return Number.isNaN(at) ||
    (isText && (!day || (+date! > 28 && !new Date(day).toJSON().startsWith(day))))
    ? undefined
    : { at, isEverywhere: isText && !zone };
};

/** What the clock of a zone, or of the system, is ahead of UTC, in ms. */
const clockOf = (timeZone: string | undefined): ((at: number) => number) => {
  let clock: Intl.DateTimeFormat | undefined;
  const read = (at: number): number => {
    if (Number.isNaN(+new Date(at))) return 0; // the day after the last one that there is
    // Swedish writes a time as ISO does.
    clock ??= new Intl.DateTimeFormat("sv", { timeZone, dateStyle: "short", timeStyle: "medium" });
    return Date.parse(`${clock.format(at).replace(" ", "T")}Z`) - Math.floor(at / 1000) * 1000 || 0;
  };
  /** `Intl` is slow: it is asked once per day, but for a day on which the clock changes (NaN). */
  const days = new Map<number, number>();
  return (at) => {
    const day = Math.floor(at / DAY_MS);
    let own = days.get(day);
    if (own === undefined) {
      own = read(day * DAY_MS);
      days.set(day, own === read((day + 1) * DAY_MS) ? own : (own = Number.NaN));
    }
    return Number.isNaN(own) ? read(at) : own;
  };
};

/** Room for the ms of one day in a date key: the longest day has 25 hours. */
const DAY_KEY = 100_000_000;

/** The number of the day of a date key. */
export const dayOf = (key: number): number => Math.floor(key / DAY_KEY);

/** The day of a date key as `yyyy-mm-dd`. */
export const dayTextOf = (key: unknown): string =>
  new Date(dayOf(key as number) * DAY_MS).toISOString().slice(0, 10);

/** Text of a day or an hour without a zone: about what the cell shows, whatever the moment is. */
const CLOCK_TEXT = /^\d{4}-\d\d-\d\d([T ][\d:.]+)?$/;
/** Whether what a filter compares with, one value or a list, depends on the time zone of the column. */
export const isOfClock = (operand: unknown): boolean =>
  [operand].flat().some((value) => CLOCK_TEXT.test(value as string));

/**
 * A date as one number that has both the day that the cell shows and the order of the moments: the number
 * of that day, and the ms on the clock. When the clock goes back, what comes after counts on, so that the
 * second 01:30 is after the first; `byClock`: it does not, and 09:30 is 09:30 on such a day too.
 */
const dateReader = (
  timeZone: string | undefined,
  byClock: boolean | undefined,
): ((value: unknown) => unknown) => {
  const aheadAt = clockOf(timeZone);
  const read = (value: unknown): unknown => {
    const isText = typeof value === "string";
    // SQL writes a space before the time.
    const date = readDate(isText && value[10] === " " ? value.replace(" ", "T") : value);
    if (!date) return plainValue(value);
    const { at, isEverywhere } = date;
    const ahead = isEverywhere ? 0 : aheadAt(at);
    const day = Math.floor((at + ahead) / DAY_MS);
    const ms = at + ahead - day * DAY_MS;
    // What a `Date` has no room for.
    const rest = isText ? +`0.${/\.\d{3}(\d+)/.exec(value)?.[1] ?? 0}` : +(value as number) - at;
    // The ms before the day began: midnight itself may be there twice.
    const back = isEverywhere || byClock ? 0 : Math.max(0, aheadAt(at - ms - 1) - ahead);
    return day * DAY_KEY + ms + back + rest;
  };
  /** Many rows have the same day. */
  const days = new Map<unknown, unknown>();
  return (value) => {
    if (typeof value !== "string" || value.length > 10) return read(value);
    let own = days.get(value);
    if (own === undefined) days.set(value, (own = read(value)));
    return own;
  };
};

// ─── The column decides ─────────────────────────────────────────────────────────

/** A value of a column of another type, or one that its type cannot read. */
const plainValue = (value: unknown): unknown => {
  if (value instanceof Date) return +value;
  if (value === 0) return 0; // and not -0
  return value == null || ["number", "string", "boolean"].includes(typeof value)
    ? value
    : String(value);
};

const readNumber = (value: unknown): unknown => {
  if (typeof value === "number" || value == null) return value;
  // Also of an object, as of a library for decimals.
  const text = String(value);
  return PLAIN_AMOUNT.test(text) ? +text : (exactOf(text) ?? plainValue(value));
};

/**
 * How the values of a column are read: an amount as a number or an `ExactAmount`, a date as a date key in
 * the `timeZone` of the column, else of the system. What the type cannot read stays text. `byClock`: a
 * date is compared with what `isOfClock`.
 */
export const valueReader = (
  column: { readonly type: string; readonly timeZone?: string | undefined },
  byClock?: boolean,
): ((value: unknown) => unknown) =>
  isAmountType(column.type)
    ? readNumber
    : column.type === "date"
      ? dateReader(column.timeZone, byClock)
      : plainValue;

/** Made once per column: a live change asks for each row. */
const keyReaders = /* @__PURE__ */ new WeakMap<object, (value: unknown) => unknown>();

/**
 * The key of the group that a value belongs to: the same one for all values that a filter `eq` with this
 * key finds, and for no other value. An amount is a number, or decimal text when a number cannot hold it; a
 * date is the text of the day and the hour that the cell shows. Not of the day alone: a filter reads that as
 * every hour of it. A key of a key is that key. What the filter cannot tell apart, an object without a text
 * of its own or a symbol, is its own key, and `pathMisfit` says that no filter finds it.
 */
export const groupKeyReader = (
  column: Parameters<typeof valueReader>[0],
): ((value: unknown) => unknown) => {
  let keyOf = keyReaders.get(column);
  if (keyOf) return keyOf;
  const read = valueReader(column, true);
  keyOf = (value) => {
    if (typeof value === "symbol") return value;
    const all = read(value);
    // The filter compares `true` with an amount as 1.
    const own = typeof all === "boolean" && isAmountType(column.type) ? +all : all;
    if (typeof own === "number") {
      if (column.type !== "date" || Number.isNaN(own)) return own + 0; // -0 is 0
      const day = dayOf(own);
      const ms = own - day * DAY_KEY;
      const rest = ms % 1; // what a `Date` has no room for
      const at = new Date(day * DAY_MS + ms - rest);
      const text = at.toJSON();
      // A year without four digits is no text that a filter reads: the moment itself is.
      return /^\d/.test(text) ? text.slice(0, 23) + String(rest).slice(2) : at;
    }
    if (own && typeof own === "object") {
      const { minor, scale, near } = own as ExactAmount;
      const text = formatDecimal(minor, scale);
      if (compareAmounts(own, near) === 0) return near;
      return scale > 0 ? text.replace(/\.?0+$/, "") : text;
    }
    return typeof value === "object" && String(own).includes("[object ") ? value : own;
  };
  keyReaders.set(column, keyOf);
  return keyOf;
};
