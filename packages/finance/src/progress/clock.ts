/**
 * The injected clock (R-NFR-10): the same shape as the grid's `clock` option. `now()` is epoch
 * milliseconds; `timeZone` is the IANA business time zone ("Europe/London"), never the browser's.
 */
export interface FinanceClock {
  readonly now: () => number;
  readonly timeZone: string;
}

const dateFormatCache = new Map<string, Intl.DateTimeFormat>();

const dateFormat = (timeZone: string): Intl.DateTimeFormat => {
  let format = dateFormatCache.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateFormatCache.set(timeZone, format);
  }
  return format;
};

/** The calendar date (`yyyy-mm-dd`) of an instant in a time zone. */
export const isoDateInZone = (epochMs: number, timeZone: string): string => {
  let year = "";
  let month = "";
  let day = "";
  for (const part of dateFormat(timeZone).formatToParts(epochMs)) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year.padStart(4, "0")}-${month}-${day}`;
};

/** "Today" (`yyyy-mm-dd`) in the clock's business time zone. */
export const todayIso = (clock: FinanceClock): string => isoDateInZone(clock.now(), clock.timeZone);

const HOUR_MS = 3_600_000;

/**
 * Epoch milliseconds of the next local midnight in the clock's time zone: the first instant whose
 * calendar date differs from today's. Found by bisection, so 23h and 25h DST days and zones whose
 * midnight does not exist are handled by the zone database rather than by arithmetic.
 */
export const nextMidnight = (clock: FinanceClock): number => {
  const start = clock.now();
  const today = isoDateInZone(start, clock.timeZone);
  let low = start;
  let high = start + 26 * HOUR_MS;
  while (isoDateInZone(high, clock.timeZone) === today) high += 26 * HOUR_MS;
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2);
    if (isoDateInZone(mid, clock.timeZone) === today) low = mid;
    else high = mid;
  }
  return high;
};

/**
 * Milliseconds until the next local midnight: the delay for the refresh timer that re-renders
 * Due/Overdue cells when the day rolls over (E-136). Always > 0.
 */
export const msUntilNextMidnight = (clock: FinanceClock): number => {
  const now = clock.now();
  return nextMidnight({ now: () => now, timeZone: clock.timeZone }) - now;
};
